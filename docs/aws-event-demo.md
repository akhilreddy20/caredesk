# CareDesk preparation for a temporary AWS event

**For the hackathon demo without a separate RDS charge, use [PostgreSQL on the existing server](aws-event-no-rds.md). Cancel an unsubmitted RDS creation form.** The RDS instructions below remain optional background for a separately chosen managed database; they are not required for that demo path.

## Current status

This is a compatibility and discovery update, not a completed AWS deployment. It adds certificate-verified RDS endpoint support, a fresh database baseline without pgvector, accurate RDS storage disclosures, and a read-only resource inventory. It does not create AWS resources, replace a workshop application, configure a public endpoint, or push code to GitHub.

Use the event account only for the duration and services permitted by its organizers. The supplied screenshots show that the EC2, RDS and CloudFront dashboards open, one EC2 instance is running, one CloudFront distribution is enabled, and there are no RDS databases in Oregon. Those observations do not establish create/update permissions, instance ownership or application health. The displayed historical EC2 cost is not a remaining-credit balance.

The event exposes `us-west-2` and `us-east-1`. The main demo region is `us-west-2`; CloudFront is global. A generated CloudFront hostname can provide browser HTTPS without a domain purchase, but origin encryption must also be configured and verified. Do not treat the existing distribution's Enabled status as proof of working end-to-end HTTPS.

## Inspect the existing resources

Use an existing Linux administration terminal with the AWS CLI and authorized event credentials. The working **SSM Session Manager** terminal is suitable when its instance role permits the reads. CloudShell is another option only if it opens successfully; the reported workshop CloudShell permission error does not need to be solved to operate the existing server. Neither a running SSM session nor an installed CLI guarantees permission for every inventory request.

From the source checkout, run:

```bash
bash scripts/aws-event-inspect.sh
```

Do not paste Bash commands into the Windows PowerShell session. The script performs only these AWS reads:

| Command | Selected information |
| --- | --- |
| `ec2 describe-instances` | Instance ID, Name/stack tags, type, architecture, OS category, image, network and instance profile |
| `ec2 describe-volumes` | Volume ID, encryption flag, size, type and attached instance IDs |
| `ssm describe-instance-information` | Instance ID, connection status and OS details |
| `cloudfront list-distributions` | Full generated domain, origins, origin protocol and cache/request policy IDs |

It excludes EC2 user data, arbitrary tag collections, CloudFront custom-header values, secrets, and application document contents. A denied read is reported while independent checks continue. An SSM `Online` status proves agent connectivity, not authorization to start a session. Discovery does not authorize replacing an unrelated workshop workload. Identify the instance's existing purpose before deploying onto it.

## RDS connection requirements

Create an encrypted PostgreSQL instance in private subnets when the event permissions and selected deployment allow it. Database ingress must be restricted to the application security group on port 5432; use the actual RDS endpoint. CareDesk accepts standard instance and cluster endpoint forms under `rds.amazonaws.com`, requires `DATABASE_SSL_MODE=verify-full`, and permits only that configured hostname/port at runtime.

The following is a placeholder configuration, not a working endpoint:

```dotenv
DATABASE_URL=postgresql://caredesk:URL_ENCODED_DATABASE_PASSWORD@caredesk-demo.REPLACE_ENDPOINT_ID.us-west-2.rds.amazonaws.com:5432/caredesk
DATABASE_SSL_MODE=verify-full
DATABASE_SSL_CA=/run/caredesk-certs/rds-us-west-2-bundle.crt
```

Use a dedicated application database and login with the appropriate grants. Keep the password in the private deployment configuration/secret store, percent-encode it in the URL, and mount the CA bundle read-only. The application performs no automatic CA download. For an Oregon RDS instance, obtain the public regional CA bundle during host setup from the official AWS trust store:

```bash
mkdir -p certs
curl --fail --silent --show-error --proto '=https' --tlsv1.2 \
  https://truststore.pki.rds.amazonaws.com/us-west-2/us-west-2-bundle.pem \
  --output certs/rds-us-west-2-bundle.crt
```

The filename extension does not change the PEM certificate content. This is a public CA bundle, not a private key. Use the standard Docker certificate mount only after an appropriate deployment configuration is prepared. Keep URL-level SSL/query overrides out of `DATABASE_URL`; use the existing explicit TLS settings. Disabling certificate verification is unsupported for remote databases. AWS documents the [regional CA bundles](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/UsingWithRDS.SSL.html) and [PostgreSQL server-identity verification](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/PostgreSQL.Concepts.General.SSL.html).

Selecting RDS never copies existing Supabase records. For this event, start with the synthetic fixtures and a new demo database. Keep the existing development database and application secrets intact.

## Fresh database and existing installations

The migration runner uses one database transaction and an advisory lock. A genuinely empty database receives a full-text baseline equivalent to the schema after migration 0003, followed by numbered migrations 0004 onward. Its ledger records the baseline SQL that actually ran and its checksum; it does not pretend that the superseded historical vector migrations executed.

On a repeat run, the baseline ledger is recognized and its checksum verified. Existing installations with a valid numbered migration history continue through the immutable original migrations. Previously recorded checksums must match. Mixed histories, missing predecessors, unknown history entries and existing untracked application tables require explicit investigation instead of being silently adopted. Errors roll back the migration transaction.

The application runtime no longer looks up the vector extension or changes its search path to that extension's schema. Search uses PostgreSQL full-text retrieval. Historical migration files remain in the repository solely for compatibility with existing installations; an already-installed shared vector extension is not automatically removed from an existing database.

After the actual AWS database and private deployment environment exist, the migration command remains:

```bash
pnpm db:migrate
```

This command modifies the selected database. It is not part of the read-only discovery step. No AWS database migration is claimed by preparing this source update.

## Public URL, cookies and Google OAuth

The current application serves React at `/` and REST at `/api` from one HTTPS origin. Once an actual secure endpoint is configured, set all three URLs consistently:

```dotenv
NODE_ENV=production
WEB_ORIGIN=https://REPLACE_WITH_GENERATED_HOSTNAME
API_ORIGIN=https://REPLACE_WITH_GENERATED_HOSTNAME
GOOGLE_REDIRECT_URI=https://REPLACE_WITH_GENERATED_HOSTNAME/api/auth/google/callback
COOKIE_SECURE=true
EXTRACTION_MODE=rules
LOCAL_ONLY_MODE=true
```

Add the exact origin and callback to the Google Web OAuth client and keep the demo accounts in its Testing audience. Preserve session cookies and OAuth query parameters through the proxy; forward the API methods and CSRF headers. Do not cache authenticated API responses or log cookie values.

Viewer HTTPS and origin HTTPS are separate settings. A CloudFront `http-only` origin fails the requested encryption-in-transit requirement; switching it to `https-only` without a valid trusted origin certificate will break requests. A complete ingress design must resolve that before deployment. AWS describes [origin protocol behavior and certificate requirements](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/RequestAndResponseBehaviorCustomOrigin.html).

## Remaining deployment work

- Establish the existing instance/distribution purpose, event permissions and an approved secure ingress path.
- Choose the IaC tool and build the event infrastructure/deployment configuration; no `/infra` stack or production CI/CD is delivered by this preparation update.
- Configure private RDS access, runtime secrets, Redis authentication/transit protection, logs, health checks, resource limits and cleanup.
- Build and run images in the AWS environment, configure the exact Google callback, then run the live sign-in, sync, OCR and action-feed checks.
- Preserve the local-only boundary: no external AI, LLM search or embeddings. The existing source still has Drive/Gmail ingestion; hosting it does not add WhatsApp/Telegram adapters that are absent from the checkout.

The Dockerfile now copies the fresh baseline into the runtime image. The existing production Compose file still assumes a separately configured HTTPS ingress and private local Redis; it is not an all-requirements-complete AWS event stack.

## References

- [CloudShell console authentication and AWS CLI](https://docs.aws.amazon.com/cloudshell/latest/userguide/working-with-aws-cli.html)
- [EC2 instance inventory](https://docs.aws.amazon.com/cli/latest/reference/ec2/describe-instances.html)
- [SSM managed-node inventory](https://docs.aws.amazon.com/cli/latest/reference/ssm/describe-instance-information.html)
- [CloudFront distribution inventory](https://docs.aws.amazon.com/cli/latest/reference/cloudfront/list-distributions.html)
