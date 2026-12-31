# TaskFlow

[![pipeline](https://github.com/thomaspeyr31/taskflow/actions/workflows/pipeline.yml/badge.svg)](https://github.com/thomaspeyr31/taskflow/actions/workflows/pipeline.yml)

[English version](README.md)

TaskFlow est une petite API REST de gestion de tâches qui sert à montrer comment construire, sécuriser et déployer un service. L'application est volontairement minimale ; l'intérêt du projet est ce qui l'entoure :

- une image de conteneur durcie, exécutée sans root ;
- un pipeline CI/CD qui teste et analyse chaque changement avant tout déploiement ;
- un code Terraform modulaire pour AWS (ECS Fargate, RDS, ALB), avec OIDC à la place de clés statiques ;
- un déploiement Kubernetes local avec pods restreints, RBAC et règles réseau ;
- une supervision avec Prometheus et un tableau de bord Grafana versionné.

## Sommaire

- [Architecture](#architecture)
- [Démarrage rapide](#démarrage-rapide)
- [API](#api)
- [Kubernetes](#kubernetes)
- [Supervision](#supervision)
- [AWS](#aws)
- [Pipeline CI/CD](#pipeline-cicd)
- [Sécurité](#sécurité)
- [Limites connues](#limites-connues)
- [Organisation du dépôt](#organisation-du-dépôt)

## Architecture

La même image tourne à trois endroits : Docker Compose pour le développement, Kubernetes pour le cluster local et ECS Fargate sur AWS. Les déploiements Kubernetes et AWS sont indépendants.

```mermaid
flowchart LR
    client([Client]) -->|HTTP| alb

    subgraph aws[AWS, eu-west-3]
        subgraph pub[Subnets publics, 2 AZ]
            alb[Application Load Balancer]
            ecs[ECS Fargate<br/>API Node.js]
        end
        subgraph priv[Subnets privés, 2 AZ]
            rds[(RDS PostgreSQL)]
        end
        ecr[ECR]
        sm[Secrets Manager]
        logs[CloudWatch Logs]
    end

    alb -->|depuis l'ALB seulement| ecs
    ecs -->|depuis ECS seulement| rds
    ecr -. image .-> ecs
    sm -. identifiants .-> ecs
    ecs -. journaux .-> logs
    gha[GitHub Actions] -->|rôle OIDC| aws
```

| Couche | Technologie |
|--------|-------------|
| API | Node.js 26, Express 5 |
| Base de données | PostgreSQL 16 |
| Conteneur | Docker, construction multi-étapes, utilisateur non root |
| Orchestration | Kubernetes (kind) en local, ECS Fargate sur AWS |
| Supervision | Prometheus, Grafana |
| Infrastructure as Code | Terraform, état distant sur S3 avec verrou DynamoDB |
| CI/CD | GitHub Actions |
| Outils de sécurité | npm audit, Checkov, Gitleaks, Trivy, Dependabot |

## Démarrage rapide

Nécessite Docker.

```bash
docker compose up --build
```

L'API écoute sur <http://localhost:3000> :

```bash
curl http://localhost:3000/health
curl -X POST http://localhost:3000/tasks -H 'Content-Type: application/json' -d '{"title":"première tâche"}'
curl http://localhost:3000/tasks
```

Pour lancer les tests, avec Node.js 24 ou plus récent et la base de Compose démarrée :

```bash
npm ci
DB_PORT=5433 npm test
```

Les tests suppriment les tâches présentes dans cette base.

## API

| Méthode | Route | Description | Succès |
|---------|-------|-------------|--------|
| `GET` | `/health` | Vérification de vie | `200` |
| `GET` | `/tasks` | Lister les tâches | `200` |
| `POST` | `/tasks` | Créer une tâche, corps `{ "title": "..." }` | `201` |
| `PUT` | `/tasks/:id` | Marquer une tâche comme faite | `200` |
| `DELETE` | `/tasks/:id` | Supprimer une tâche | `204` |

Une tâche a la forme `{ id, title, done, created_at }`. Une entrée invalide renvoie `400`, une tâche inconnue `404`. La table est créée au démarrage.

La configuration passe par des variables d'environnement :

| Variable | Défaut |
|----------|--------|
| `PORT` | `3000` |
| `DB_HOST` | `localhost` |
| `DB_PORT` | `5432` |
| `DB_USER` | `taskflow` |
| `DB_PASSWORD` | `taskflow` |
| `DB_NAME` | `taskflow` |
| `METRICS_PORT` | non défini, métriques désactivées |

## Kubernetes

Le dossier [`k8s/`](k8s) fait tourner trois copies de l'API et un StatefulSet PostgreSQL sur un cluster [kind](https://kind.sigs.k8s.io/) local.

| Contrôle | Mise en œuvre |
|----------|---------------|
| Durcissement des pods | Profil Pod Security `restricted`, système de fichiers en lecture seule, aucune capacité Linux |
| Moindre privilège | Aucun jeton d'API dans les pods ; un rôle de lecture qui ne voit pas les Secrets |
| Isolation réseau | Tout trafic refusé par défaut, puis ouvert flux par flux |
| Secrets | Mot de passe de la base généré au déploiement, jamais commité |

L'installation et les vérifications sont décrites dans [k8s/README.md](k8s/README.md#en-français).

## Supervision

Prometheus et Grafana tournent dans un namespace `monitoring` séparé, avec les mêmes restrictions de pods que l'application.

```mermaid
flowchart LR
    grafana[Grafana] -->|9090| prometheus[Prometheus]
    prometheus -->|9464, toutes les 10 s| api[API, 3 copies]
```

- **Port séparé :** l'API publie ses métriques sur le port 9464, jamais sur le port public. Seul Prometheus peut le joindre.
- **Aucun droit sur Kubernetes :** Prometheus trouve chaque copie grâce au DNS.
- **Tableau de bord versionné :** la source de données et le tableau de bord sont chargés depuis les fichiers de [`k8s/monitoring/`](k8s/monitoring).

Le tableau de bord montre les copies en marche, le trafic, les erreurs serveur, la latence p95, la répartition de la charge, la mémoire et le CPU.

![Tableau de bord Grafana : trois copies, trafic, erreurs, latence et répartition de la charge](docs/grafana.png)

Sur cette capture, une copie a été supprimée en pleine charge : une quatrième adresse prend le relais dans le graphique de répartition.

## AWS

```
infra/
├── bootstrap/        une seule fois : bucket S3 et table DynamoDB pour l'état distant
├── bootstrap-ci/     une seule fois : rôle IAM pris par GitHub Actions via OIDC
├── modules/
│   ├── network/      VPC, subnets, security groups
│   ├── database/     RDS PostgreSQL, identifiants dans Secrets Manager
│   └── compute/      ECR, ECS Fargate, load balancer
└── environments/
    └── dev/          assemble les modules
```

> **Coût :** ces étapes créent des ressources AWS payantes.

1. Créer l'état distant et le rôle de la CI, une fois par compte AWS :

   ```bash
   export AWS_REGION=eu-west-3
   (cd infra/bootstrap && ./create-backend.sh)
   cd infra/bootstrap-ci
   terraform init
   terraform apply -var="github_owner=<owner>" -var="github_repo=taskflow"
   ```

2. Dans le dépôt GitHub, créer l'environnement `dev` et ces variables Actions :

   | Variable | Valeur |
   |----------|--------|
   | `AWS_ROLE_ARN` | sortie `role_arn` de l'étape précédente |
   | `AWS_ENABLED` | `true` |

3. Pousser sur `main`. Le pipeline construit, analyse et déploie l'image.

Pour supprimer l'environnement, lancer `terraform init` puis `terraform destroy` dans `infra/environments/dev`. Détails : [bootstrap](infra/bootstrap/README.md), [bootstrap-ci](infra/bootstrap-ci/README.md).

## Pipeline CI/CD

[`pipeline.yml`](.github/workflows/pipeline.yml) s'exécute à chaque pull request et à chaque push sur `main`.

| Job | Rôle | Exécution |
|-----|------|-----------|
| `test` | Audit des dépendances, puis tests de l'API sur PostgreSQL | Toujours |
| `security-iac` | Checkov sur le code Terraform | Toujours |
| `security-secrets` | Gitleaks sur tout l'historique Git | Toujours |
| `build` | Construction de l'image et analyse Trivy | Si les jobs précédents réussissent |
| `plan` | `terraform plan` publié sur la pull request | Pull requests, si `AWS_ENABLED` vaut `true` |
| `deploy` | Envoi de l'image analysée, puis `terraform apply` | `main`, si `AWS_ENABLED` vaut `true` |

Sans `AWS_ENABLED`, les tests et les analyses tournent sans compte AWS et rien n'est déployé.

## Sécurité

- **Aucune clé AWS statique :** GitHub Actions obtient des identifiants temporaires via OIDC.
- **Rôle CI limité :** les droits IAM couvrent seulement les rôles du projet, et les principaux services sont restreints à une région.
- **Contrôles bloquants :** une nouvelle mauvaise configuration, un secret exposé ou une vulnérabilité haute ou critique corrigeable arrête le pipeline.
- **Actions figées :** les GitHub Actions sont référencées par SHA de commit et mises à jour par Dependabot.

Les risques acceptés, leur justification et leur correction en production sont décrits dans [SECURITY.md](SECURITY.md) (en anglais).

## Limites connues

- L'environnement AWS est un environnement `dev` : HTTP seulement, base sur une seule zone, conteneurs de l'API en subnets publics.
- La dernière version du déploiement AWS a été validée statiquement, pas encore sur un compte réel.
- Le déploiement Kubernetes vise un cluster local à un seul nœud, sans Ingress, TLS ni sauvegarde de la base. Les métriques sont gardées 24 heures au plus et perdues si Prometheus redémarre.
- La supervision couvre seulement le déploiement Kubernetes, sans alertes.
- Checkov analyse uniquement `infra/` ; les manifestes Kubernetes ne sont pas encore analysés dans la CI.

## Organisation du dépôt

```
taskflow/
├── src/                  API et tests
├── k8s/                  manifestes Kubernetes et supervision
├── infra/                Terraform
├── .github/              pipeline et Dependabot
├── Dockerfile
├── docker-compose.yml
└── SECURITY.md
```
