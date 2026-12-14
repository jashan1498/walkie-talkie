# Deploying

Production is one EC2 instance in eu-north-1 (Stockholm) running the server and Caddy with Docker Compose. Caddy gets the TLS certificate from Let's Encrypt. The database (PGlite) and the saved audio live in a Docker volume on the instance's encrypted disk. The phone builds from EAS talk to it over HTTPS and WSS. It costs under $20 a month (instance, public IP and disk); [take it down](#taking-it-down) when you're done.

Run everything below from the repo root, in one terminal, because later steps reuse the variables earlier ones set.

## 0. AWS profile

With an access key for your own AWS account:

```bash
aws configure --profile walkie
export AWS_PROFILE=walkie AWS_REGION=eu-north-1
aws sts get-caller-identity
```

## 1. Firewall and SSH key

```bash
VPC=$(aws ec2 describe-vpcs --filters Name=is-default,Values=true --query 'Vpcs[0].VpcId' --output text)
SG=$(aws ec2 create-security-group --group-name walkie --description "Walkie server" --vpc-id $VPC --query GroupId --output text)
aws ec2 authorize-security-group-ingress --group-id $SG --protocol tcp --port 22 --cidr $(curl -s https://checkip.amazonaws.com)/32
aws ec2 authorize-security-group-ingress --group-id $SG --protocol tcp --port 80 --cidr 0.0.0.0/0
aws ec2 authorize-security-group-ingress --group-id $SG --protocol tcp --port 443 --cidr 0.0.0.0/0
aws ec2 create-key-pair --key-name walkie --query KeyMaterial --output text > ~/.ssh/walkie.pem && chmod 600 ~/.ssh/walkie.pem
```

## 2. The instance

An arm64 Ubuntu instance with a fixed IP address. On first boot, [`deploy/cloud-init.sh`](../deploy/cloud-init.sh) installs Docker and clones this repo.

```bash
AMI=$(aws ssm get-parameter --name /aws/service/canonical/ubuntu/server/24.04/stable/current/arm64/hvm/ebs-gp3/ami-id --query Parameter.Value --output text)
INSTANCE=$(aws ec2 run-instances --image-id $AMI --instance-type t4g.small --key-name walkie --security-group-ids $SG \
  --user-data file://deploy/cloud-init.sh \
  --block-device-mappings 'DeviceName=/dev/sda1,Ebs={VolumeSize=20,VolumeType=gp3,Encrypted=true}' \
  --tag-specifications 'ResourceType=instance,Tags=[{Key=Name,Value=walkie}]' --query 'Instances[0].InstanceId' --output text)
aws ec2 wait instance-running --instance-ids $INSTANCE
ALLOC=$(aws ec2 allocate-address --query AllocationId --output text)
aws ec2 associate-address --instance-id $INSTANCE --allocation-id $ALLOC
IP=$(aws ec2 describe-addresses --allocation-ids $ALLOC --query 'Addresses[0].PublicIp' --output text)
DOMAIN=$(echo $IP | tr . -).sslip.io
echo "INSTANCE=$INSTANCE ALLOC=$ALLOC SG=$SG IP=$IP DOMAIN=$DOMAIN"
```

Keep that last line somewhere: you need it to take the server down later.

`sslip.io` turns the IP address into a host name (`13-48-10-20.sslip.io` resolves to `13.48.10.20`), which is enough for Let's Encrypt. A domain of your own works the same way with an A record pointing at the IP.

## 3. Start it

Wait for the first boot to finish installing Docker (a few minutes; it prints `status: done`):

```bash
ssh -o StrictHostKeyChecking=accept-new -i ~/.ssh/walkie.pem ubuntu@$IP cloud-init status --wait
```

Write the server's settings locally. `deploy/.env` is ignored by git.

```bash
cp deploy/.env.example deploy/.env
sed -i '' "s/^DOMAIN=.*/DOMAIN=$DOMAIN/; s/^JWT_SECRET=.*/JWT_SECRET=$(openssl rand -hex 32)/" deploy/.env
```

Open `deploy/.env` and paste in `OPENAI_API_KEY` (transcripts) and `ANTHROPIC_API_KEY` (the handover). Then copy it up and start:

```bash
scp -i ~/.ssh/walkie.pem deploy/.env ubuntu@$IP:walkie-talkie/deploy/.env
ssh -i ~/.ssh/walkie.pem ubuntu@$IP 'cd walkie-talkie && docker compose -f deploy/compose.yaml up -d --build'
```

The first build takes a few minutes, and Caddy needs a few seconds more for the certificate. Check it from anywhere:

```bash
curl https://$DOMAIN/api/health
```

`"transcription":"openai"` means the OpenAI key was picked up.

To ship a change later:

```bash
ssh -i ~/.ssh/walkie.pem ubuntu@$IP 'cd walkie-talkie && git pull && docker compose -f deploy/compose.yaml up -d --build'
```

## 4. Point the apps and the README at it

```bash
sed -i '' "s#https://walkie.example.com#https://$DOMAIN#" apps/mobile/eas.json
sed -i '' "s#https://<add after deploy>#https://$DOMAIN#" README.md
```

## 5. Phone builds with EAS

Native builds come from EAS Build and reach the server through `EXPO_PUBLIC_API_URL` in `apps/mobile/eas.json`. `eas init` links the app to your Expo account and writes the project ID into `app.json`.

```bash
cd apps/mobile && npx eas-cli@latest login && npx eas-cli@latest init
```

Android APK to install directly (the build page shows a QR code and a download link):

```bash
npx eas-cli@latest build --profile preview --platform android
```

iOS on TestFlight (needs a paid Apple Developer account):

```bash
npx eas-cli@latest build --profile production --platform ios --auto-submit
```

Without an Apple Developer account, build for the iOS Simulator instead. It still talks to the production server:

```bash
npx eas-cli@latest build --profile simulator --platform ios
```

Commit `app.json`, `eas.json` and `README.md` afterwards, so the repo shows the live server.

## Taking it down

```bash
aws ec2 terminate-instances --instance-ids $INSTANCE
aws ec2 wait instance-terminated --instance-ids $INSTANCE
aws ec2 release-address --allocation-id $ALLOC
aws ec2 delete-security-group --group-id $SG
aws ec2 delete-key-pair --key-name walkie && rm ~/.ssh/walkie.pem
```
