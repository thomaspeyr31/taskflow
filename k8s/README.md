# TaskFlow on Kubernetes

🇫🇷 [Version française](#en-français)

Runs the TaskFlow API and its PostgreSQL database on a local [kind](https://kind.sigs.k8s.io/) cluster, with security controls applied to every layer. The AWS deployment (ECS Fargate) in [`infra/`](../infra) is independent and unchanged.

| Control | How | File |
|---|---|---|
| No root, no privileges | `restricted` Pod Security Standard enforced on the namespace; read-only filesystem, all capabilities dropped | `00-namespace.yaml`, `20-database.yaml`, `30-api.yaml` |
| Least privilege | API and database have no Kubernetes permissions and no mounted token; a read-only role cannot read Secrets | `10-rbac.yaml` |
| Network isolation | Deny by default; only labelled clients reach the API, only the API reaches the database | `40-network-policies.yaml` |
| No password in Git | The database Secret is generated at deployment time | command below |

```bash
docker build -t taskflow-api:1.0.0 .
kind create cluster --config k8s/kind-cluster.yaml
kind load docker-image taskflow-api:1.0.0 --name taskflow
kubectl apply -f k8s/00-namespace.yaml
kubectl -n taskflow create secret generic taskflow-db --from-literal=password="$(openssl rand -hex 24)"
kubectl apply -k k8s/
kubectl -n taskflow port-forward svc/taskflow-api 8080:80   # http://localhost:8080/health
```

**Known limits:** single node, single database instance without backup, no TLS or Ingress. Secrets are passed as environment variables and images are not pinned by digest.

## En français

Fait tourner l'API TaskFlow et sa base PostgreSQL sur un cluster [kind](https://kind.sigs.k8s.io/) local. Le déploiement AWS (ECS Fargate) de [`infra/`](../infra) est indépendant et reste inchangé.

- **Ni root ni privilèges :** profil `restricted` imposé, système de fichiers en lecture seule, capacités retirées.
- **Moindre privilège :** l'API et la base n'ont aucun droit sur Kubernetes ; le rôle de lecture ne voit pas les Secrets.
- **Réseau fermé par défaut :** seuls les clients autorisés joignent l'API, et seule l'API joint la base.
- **Aucun mot de passe dans Git :** le Secret est généré au déploiement.

**Limites connues :** un seul nœud, une seule base sans sauvegarde, ni TLS ni Ingress. Les secrets passent par des variables d'environnement et les images ne sont pas figées par empreinte.
