#!/usr/bin/env bash
# Read-only discovery for the temporary us-west-2 workshop account.
# Run in a Linux terminal with the AWS CLI and authorized event credentials.
# An existing SSM session can use its instance role; CloudShell is optional.
# Selected fields intentionally exclude user data, credentials, full tags,
# CloudFront custom headers, environment values and document contents.
set -u

if ! command -v aws >/dev/null 2>&1; then
  printf '%s\n' 'AWS CLI was not found. Inspect these fields in the AWS Console, or use a terminal with the CLI and authorized event credentials.' >&2
  exit 1
fi

caredesk_inspection_failed=0
inspect() {
  local label="$1"
  shift
  printf '\n%s\n' "$label"
  if "$@"; then
    return 0
  else
    caredesk_inspection_failed=1
    printf '%s\n' 'This read failed. Keep the error; the remaining independent checks will continue.' >&2
  fi
}

inspect 'EC2 instances in us-west-2' \
  aws ec2 describe-instances \
    --region us-west-2 \
    --filters 'Name=instance-state-name,Values=running,stopped' \
    --query "Reservations[].Instances[].{Id:InstanceId,Name:Tags[?Key=='Name']|[0].Value,Stack:Tags[?Key=='aws:cloudformation:stack-name']|[0].Value,Type:InstanceType,State:State.Name,Architecture:Architecture,Platform:PlatformDetails,Image:ImageId,PublicDNS:PublicDnsName,Vpc:VpcId,Subnet:SubnetId,SecurityGroups:SecurityGroups[].GroupId,InstanceProfile:IamInstanceProfile.Arn}" \
    --output json --no-cli-pager

inspect 'Systems Manager connection status' \
  aws ssm describe-instance-information \
    --region us-west-2 \
    --query 'InstanceInformationList[].{Id:InstanceId,Status:PingStatus,OS:PlatformName,Version:PlatformVersion}' \
    --output json --no-cli-pager

inspect 'EBS volume encryption and attachments in us-west-2' \
  aws ec2 describe-volumes \
    --region us-west-2 \
    --query 'Volumes[].{Id:VolumeId,Encrypted:Encrypted,SizeGiB:Size,Type:VolumeType,AttachedTo:Attachments[].InstanceId}' \
    --output json --no-cli-pager

inspect 'CloudFront domains and origin settings' \
  aws cloudfront list-distributions \
    --region us-east-1 \
    --query 'DistributionList.Items[].{Id:Id,Domain:DomainName,Enabled:Enabled,Status:Status,Origins:Origins.Items[].{OriginId:Id,Host:DomainName,OriginProtocol:CustomOriginConfig.OriginProtocolPolicy,HTTPPort:CustomOriginConfig.HTTPPort,HTTPSPort:CustomOriginConfig.HTTPSPort,VpcOrigin:VpcOriginConfig.VpcOriginId},DefaultBehavior:DefaultCacheBehavior.{Origin:TargetOriginId,ViewerProtocol:ViewerProtocolPolicy,CachePolicy:CachePolicyId,RequestPolicy:OriginRequestPolicyId,Methods:AllowedMethods.Items},PathBehaviors:CacheBehaviors.Items[].{Path:PathPattern,Origin:TargetOriginId,ViewerProtocol:ViewerProtocolPolicy,CachePolicy:CachePolicyId,RequestPolicy:OriginRequestPolicyId}}' \
    --output json --no-cli-pager

exit "$caredesk_inspection_failed"
