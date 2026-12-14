# Deploying

Production is one EC2 instance in eu-north-1 (Stockholm) running the server and Caddy with Docker Compose. Caddy gets the TLS certificate from Let's Encrypt. The database (PGlite) and the saved audio live in a Docker volume on the instance's encrypted disk. The phone builds from EAS talk to it over HTTPS and WSS.

Run the AWS commands from your own machine with your personal account, using a CLI profile called `walkie`.

```bash
export AWS_PROFILE=walkie AWS_REGION=eu-north-1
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

An arm64 Ubuntu instance with a fixed IP address.

```bash
AMI=$(aws ssm get-parameter --name /aws/service/canonical/ubuntu/server/24.04/stable/current/arm64/hvm/ebs-gp3/ami-id --query Parameter.Value --output text)
INSTANCE=$(aws ec2 run-instances --image-id $AMI --instance-type t4g.small --key-name walkie --security-group-ids $SG \
  --block-device-mappings 'DeviceName=/dev/sda1,Ebs={VolumeSize=20,VolumeType=gp3,Encrypted=true}' \
  --tag-specifications 'ResourceType=instance,Tags=[{Key=Name,Value=walkie}]' --query 'Instances[0].InstanceId' --output text)
aws ec2 wait instance-running --instance-ids $INSTANCE
ALLOC=$(aws ec2 allocate-address --query AllocationId --output text)
aws ec2 associate-address --instance-id $INSTANCE --allocation-id $ALLOC
IP=$(aws ec2 describe-addresses --allocation-ids $ALLOC --query 'Addresses[0].PublicIp' --output text)
echo "DOMAIN=$(echo $IP | tr . -).sslip.io"
```

`sslip.io` turns the IP address into a host name (`13-48-10-20.sslip.io` resolves to `13.48.10.20`), which is enough for Let's Encrypt. A domain of your own works the same way with an A record pointing at the IP.

## 3. Start it

```bash
ssh -i ~/.ssh/walkie.pem ubuntu@$IP
```

On the instance:

```bash
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker ubuntu
exit
```

Log in again so the docker group applies, then:

```bash
git clone https://github.com/<you>/walkie-talkie.git && cd walkie-talkie
cp deploy/.env.example deploy/.env
nano deploy/.env   # DOMAIN, JWT_SECRET (openssl rand -hex 32), OPENAI_API_KEY, ANTHROPIC_API_KEY
docker compose -f deploy/compose.yaml up -d --build
```

The first build takes a few minutes. Check it from anywhere:

```bash
curl https://<your DOMAIN>/api/health
```

To ship a change later:

```bash
git pull && docker compose -f deploy/compose.yaml up -d --build
```

## 4. Phone builds with EAS

Native builds come from EAS Build and reach the server through `EXPO_PUBLIC_API_URL`. Set it in `apps/mobile/eas.json` to `https://<your DOMAIN>` first.

```bash
cd apps/mobile && npx eas-cli login && npx eas-cli init
```

Android APK to install directly (the build page shows a QR code):

```bash
npx eas-cli build --profile preview --platform android
```

iOS on TestFlight (needs an Apple Developer account):

```bash
npx eas-cli build --profile production --platform ios --auto-submit
```

## Taking it down

```bash
aws ec2 terminate-instances --instance-ids $INSTANCE && aws ec2 release-address --allocation-id $ALLOC
```
