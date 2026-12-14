#!/bin/bash
# Runs once, as root, on the instance's first boot (EC2 user data).
# Installs Docker and clones the repo; the secrets and the start come after, over SSH.
set -euxo pipefail

curl -fsSL https://get.docker.com | sh
usermod -aG docker ubuntu
sudo -u ubuntu git clone https://github.com/jashan1498/walkie-talkie.git /home/ubuntu/walkie-talkie
