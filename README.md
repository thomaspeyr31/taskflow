# TaskFlow

[![pipeline](https://github.com/thomaspeyr31/taskflow/actions/workflows/pipeline.yml/badge.svg)](https://github.com/thomaspeyr31/taskflow/actions/workflows/pipeline.yml)

[Version française](README.fr.md)

TaskFlow is a small task-management REST API used to demonstrate how to build, secure and deploy a service. The application is deliberately minimal; the focus is on what surrounds it:

- a hardened, non-root container image;
- a CI/CD pipeline that tests and scans every change before anything is deployed;
- modular Terraform for AWS (ECS Fargate, RDS, ALB), with OIDC instead of static keys;
- a local Kubernetes deployment with restricted pods, RBAC and network policies;
- monitoring with Prometheus and a versioned Grafana dashboard.

## Contents

- [Architecture](#architecture)
- [Quick start](#quick-start)
- [API](#api)
- [Kubernetes](#kubernetes)
- [Monitoring](#monitoring)
- [AWS](#aws)
- [CI/CD pipeline](#cicd-pipeline)
- [Security](#security)
- [Known limits](#known-limits)
- [Project layout](#project-layout)

## Architecture

The same image runs in three places: Docker Compose for development, Kubernetes for the local cluster, and ECS Fargate on AWS. The Kubernetes and AWS deployments are independent.

```mermaid
flowchart LR
    client([Client]) -->|HTTP| alb

    subgraph aws[AWS, eu-west-3]
        subgraph pub[Public subnets, 2 AZ]
            alb[Application Load Balancer]
            ecs[ECS Fargate<br/>Node.js API]
        end
        subgraph priv[Private subnets, 2 AZ]
            rds[(RDS PostgreSQL)]
        end
        ecr[ECR]
        sm[Secrets Manager]
        logs[CloudWatch Logs]
    end

    alb -->|from ALB only| ecs
    ecs -->|from ECS only| rds
    ecr -. image .-> ecs
    sm -. credentials .-> ecs
    ecs -. logs .-> logs
    gha[GitHub Actions] -->|OIDC role| aws
```

| Layer | Technology |
|-------|------------|
| API | Node.js 26, Express 5 |
| Database | PostgreSQL 16 |
| Container | Docker, multi-stage build, non-root user |
| Orchestration | Kubernetes (kind) locally, ECS Fargate on AWS |
| Monitoring | Prometheus, Grafana |
| Infrastructure as Code | Terraform, remote state on S3 with DynamoDB lock |
| CI/CD | GitHub Actions |
| Security tooling | npm audit, Checkov, Gitleaks, Trivy, Dependabot |

## Quick start

Requires Docker.

```bash
docker compose up --build
```

The API listens on <http://localhost:3000>:

```bash
curl http://localhost:3000/health
curl -X POST http://localhost:3000/tasks -H 'Content-Type: application/json' -d '{"title":"first task"}'
curl http://localhost:3000/tasks
```

To run the tests, with Node.js 24 or later and the Compose database started:

```bash
npm ci
DB_PORT=5433 npm test
```

The tests delete the existing tasks in that database.

## API

| Method | Route | Description | Success |
|--------|-------|-------------|---------|
| `GET` | `/health` | Liveness check | `200` |
| `GET` | `/tasks` | List all tasks | `200` |
| `POST` | `/tasks` | Create a task, body `{ "title": "..." }` | `201` |
| `PUT` | `/tasks/:id` | Mark a task as done | `200` |
| `DELETE` | `/tasks/:id` | Delete a task | `204` |

A task has the form `{ id, title, done, created_at }`. Invalid input returns `400` and an unknown task `404`. The table is created at startup.

Configuration uses environment variables:

| Variable | Default |
|----------|---------|
| `PORT` | `3000` |
| `DB_HOST` | `localhost` |
| `DB_PORT` | `5432` |
| `DB_USER` | `taskflow` |
| `DB_PASSWORD` | `taskflow` |
| `DB_NAME` | `taskflow` |
| `METRICS_PORT` | not set, metrics disabled |

## Kubernetes

The [`k8s/`](k8s) directory runs three replicas of the API and a PostgreSQL StatefulSet on a local [kind](https://kind.sigs.k8s.io/) cluster.

| Control | Implementation |
|---------|----------------|
| Pod hardening | `restricted` Pod Security Standard, read-only filesystem, no Linux capabilities |
| Least privilege | No API token in the pods; a read-only role that cannot read Secrets |
| Network isolation | All traffic denied by default, then opened flow by flow |
| Secrets | Database password generated at deployment, never committed |

Installation and verification steps are in [k8s/README.md](k8s/README.md).

## Monitoring

Prometheus and Grafana run in a separate `monitoring` namespace, with the same pod restrictions as the application.

```mermaid
flowchart LR
    grafana[Grafana] -->|9090| prometheus[Prometheus]
    prometheus -->|9464, every 10 s| api[API, 3 replicas]
```

- **Separate port:** the API serves its metrics on port 9464, never on the public port. Only Prometheus can reach it.
- **No Kubernetes permissions:** Prometheus finds each replica through DNS.
- **Dashboard as code:** the data source and the dashboard are provisioned from files in [`k8s/monitoring/`](k8s/monitoring).

The dashboard shows the running replicas, traffic, server errors, p95 latency, load distribution, memory and CPU.

![Grafana dashboard: three replicas, traffic, error rate, latency and load distribution](docs/grafana.png)

In this capture, one replica was deleted under load: a fourth address takes over in the load distribution graph.

## AWS

```
infra/
├── bootstrap/        one-time: S3 bucket and DynamoDB table for the remote state
├── bootstrap-ci/     one-time: IAM role assumed by GitHub Actions through OIDC
├── modules/
│   ├── network/      VPC, subnets, security groups
│   ├── database/     RDS PostgreSQL, credentials in Secrets Manager
│   └── compute/      ECR, ECS Fargate, load balancer
└── environments/
    └── dev/          assembles the modules
```

> **Cost:** these steps create billed AWS resources.

1. Create the remote state and the CI role, once per AWS account:

   ```bash
   export AWS_REGION=eu-west-3
   (cd infra/bootstrap && ./create-backend.sh)
   cd infra/bootstrap-ci
   terraform init
   terraform apply -var="github_owner=<owner>" -var="github_repo=taskflow"
   ```

2. In the GitHub repository, create the `dev` environment and these Actions variables:

   | Variable | Value |
   |----------|-------|
   | `AWS_ROLE_ARN` | `role_arn` output of the previous step |
   | `AWS_ENABLED` | `true` |

3. Push to `main`. The pipeline builds, scans and deploys the image.

To remove the environment, run `terraform init`, then `terraform destroy` in `infra/environments/dev`. Details: [bootstrap](infra/bootstrap/README.md), [bootstrap-ci](infra/bootstrap-ci/README.md).

## CI/CD pipeline

[`pipeline.yml`](.github/workflows/pipeline.yml) runs on every pull request and every push to `main`.

| Job | Role | Runs |
|-----|------|------|
| `test` | Dependency audit, then API tests against PostgreSQL | Always |
| `security-iac` | Checkov on the Terraform code | Always |
| `security-secrets` | Gitleaks on the full Git history | Always |
| `build` | Image build and Trivy scan | If the previous jobs pass |
| `plan` | `terraform plan` posted on the pull request | Pull requests, if `AWS_ENABLED` is `true` |
| `deploy` | Push of the scanned image, then `terraform apply` | `main`, if `AWS_ENABLED` is `true` |

Without `AWS_ENABLED`, tests and scans run without an AWS account and nothing is deployed.

## Security

- **No static AWS keys:** GitHub Actions gets temporary credentials through OIDC.
- **Limited CI role:** IAM permissions cover only the project's roles, and the main services are restricted to one region.
- **Blocking checks:** a new misconfiguration, a leaked secret or a fixable high or critical vulnerability stops the pipeline.
- **Pinned actions:** GitHub Actions are referenced by commit SHA and updated by Dependabot.

Accepted risks, their justification and the production remediation are documented in [SECURITY.md](SECURITY.md).

## Known limits

- The AWS environment is a `dev` setup: HTTP only, single-AZ database, API containers in public subnets.
- The latest version of the AWS deployment has been validated statically, not yet on a live account.
- The Kubernetes deployment targets a local, single-node cluster, without Ingress, TLS or database backup. Metrics are kept for 24 hours at most and lost when Prometheus restarts.
- Monitoring covers the Kubernetes deployment only, without alerting.
- Checkov scans `infra/` only; the Kubernetes manifests are not yet scanned in CI.

## Project layout

```
taskflow/
├── src/                  API and tests
├── k8s/                  Kubernetes manifests and monitoring
├── infra/                Terraform
├── .github/              pipeline and Dependabot
├── Dockerfile
├── docker-compose.yml
└── SECURITY.md
```
