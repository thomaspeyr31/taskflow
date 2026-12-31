# TaskFlow on Kubernetes

[Version française](#en-français)

Runs three replicas of the TaskFlow API and its PostgreSQL database on a local [kind](https://kind.sigs.k8s.io/) cluster, with security controls at every layer. The AWS deployment in [`infra/`](../infra) is independent.

| Control | Implementation | File |
|---|---|---|
| Pod hardening | `restricted` Pod Security Standard on the namespace, read-only filesystem, all capabilities dropped | `00-namespace.yaml`, `20-database.yaml`, `30-api.yaml` |
| Least privilege | No Kubernetes permissions or token for the API and the database; a read-only role that cannot read Secrets | `10-rbac.yaml` |
| Network isolation | Deny by default; only labelled clients reach the API, only the API reaches the database, only Prometheus reads the metrics | `40-network-policies.yaml` |
| Secrets | Database password generated at deployment, never committed | |

## Deploy

Requires Docker, kind and kubectl. Run from the repository root.

```bash
# Build the image and load it into a new cluster
docker build -t taskflow-api:1.1.0 .
kind create cluster --config k8s/kind-cluster.yaml
kind load docker-image taskflow-api:1.1.0 --name taskflow

# Deploy
kubectl apply -f k8s/00-namespace.yaml
kubectl -n taskflow create secret generic taskflow-db --from-literal=password="$(openssl rand -hex 24)"
kubectl apply -k k8s/
kubectl -n taskflow rollout status deployment/taskflow-api

# Open http://localhost:8080/health
kubectl -n taskflow port-forward svc/taskflow-api 8080:80
```

## Verify

Start the two test clients first: `kubectl apply -f k8s/tests/`

| Check | Command | Expected result |
|---|---|---|
| Self-healing | `kubectl -n taskflow delete pod -l app=taskflow-api` | The three pods are recreated and the tasks are kept |
| Pod hardening | `kubectl -n taskflow run root-test --image=nginx` | Rejected by the `restricted` profile |
| Allowed client | `kubectl -n taskflow exec client-autorise -- wget -qO- -T 5 http://taskflow-api/health` | `{"status":"ok"}` |
| Unknown client | `kubectl -n taskflow exec client-inconnu -- wget -qO- -T 5 http://taskflow-api/health` | Fails: the network policies block it |
| Least privilege | `kubectl -n taskflow auth can-i get secrets --as=system:serviceaccount:taskflow:taskflow-viewer` | `no` |

## Monitoring

Prometheus and Grafana run in their own namespace, with the same pod restrictions and a closed network.

```bash
kubectl apply -f k8s/monitoring/namespace.yaml
kubectl -n monitoring create secret generic grafana-admin --from-literal=password="$(openssl rand -hex 12)"
kubectl apply -k k8s/monitoring/
kubectl -n monitoring rollout status deployment/grafana

# Show the generated password
kubectl -n monitoring get secret grafana-admin -o jsonpath='{.data.password}' | base64 -d; echo

# Open http://localhost:3001/d/taskflow, user: admin
kubectl -n monitoring port-forward svc/grafana 3001:80
```

Generate some traffic from another terminal, with the test clients started:

```bash
kubectl -n taskflow exec client-autorise -- sh -c 'for i in $(seq 500); do wget -qO- http://taskflow-api/tasks > /dev/null; done'
```

Only Prometheus can read the metrics. This command must fail, even from the allowed client:

```bash
kubectl -n taskflow exec client-autorise -- wget -qO- -T 5 http://taskflow-api-metrics:9464/metrics
```

## Clean up

```bash
kind delete cluster --name taskflow
```

This deletes the cluster and its data.

## Known limits

Single node, one database instance without backup, no Ingress or TLS. Secrets are passed as environment variables and images are not pinned by digest.

---

## En français

Fait tourner trois copies de l'API TaskFlow et sa base PostgreSQL sur un cluster [kind](https://kind.sigs.k8s.io/) local, avec des contrôles de sécurité à chaque couche. Le déploiement AWS de [`infra/`](../infra) est indépendant.

| Contrôle | Mise en œuvre | Fichier |
|---|---|---|
| Durcissement des pods | Profil `restricted` imposé au namespace, système de fichiers en lecture seule, capacités retirées | `00-namespace.yaml`, `20-database.yaml`, `30-api.yaml` |
| Moindre privilège | Ni droits Kubernetes ni jeton pour l'API et la base ; un rôle de lecture qui ne voit pas les Secrets | `10-rbac.yaml` |
| Isolation réseau | Tout est refusé par défaut ; seuls les clients autorisés joignent l'API, seule l'API joint la base, seul Prometheus lit les métriques | `40-network-policies.yaml` |
| Secrets | Mot de passe de la base généré au déploiement, jamais commité | |

### Déployer

Nécessite Docker, kind et kubectl. À lancer depuis la racine du dépôt.

```bash
# Construire l'image et la charger dans un nouveau cluster
docker build -t taskflow-api:1.1.0 .
kind create cluster --config k8s/kind-cluster.yaml
kind load docker-image taskflow-api:1.1.0 --name taskflow

# Déployer
kubectl apply -f k8s/00-namespace.yaml
kubectl -n taskflow create secret generic taskflow-db --from-literal=password="$(openssl rand -hex 24)"
kubectl apply -k k8s/
kubectl -n taskflow rollout status deployment/taskflow-api

# Ouvrir http://localhost:8080/health
kubectl -n taskflow port-forward svc/taskflow-api 8080:80
```

### Vérifier

Démarrer d'abord les deux clients de test : `kubectl apply -f k8s/tests/`

| Vérification | Commande | Résultat attendu |
|---|---|---|
| Réparation automatique | `kubectl -n taskflow delete pod -l app=taskflow-api` | Les trois pods sont recréés et les tâches conservées |
| Durcissement des pods | `kubectl -n taskflow run root-test --image=nginx` | Refusé par le profil `restricted` |
| Client autorisé | `kubectl -n taskflow exec client-autorise -- wget -qO- -T 5 http://taskflow-api/health` | `{"status":"ok"}` |
| Client inconnu | `kubectl -n taskflow exec client-inconnu -- wget -qO- -T 5 http://taskflow-api/health` | Échec : les règles réseau le bloquent |
| Moindre privilège | `kubectl -n taskflow auth can-i get secrets --as=system:serviceaccount:taskflow:taskflow-viewer` | `no` |

### Supervision

Prometheus et Grafana tournent dans leur propre namespace, avec les mêmes restrictions de pods et un réseau fermé.

```bash
kubectl apply -f k8s/monitoring/namespace.yaml
kubectl -n monitoring create secret generic grafana-admin --from-literal=password="$(openssl rand -hex 12)"
kubectl apply -k k8s/monitoring/
kubectl -n monitoring rollout status deployment/grafana

# Afficher le mot de passe généré
kubectl -n monitoring get secret grafana-admin -o jsonpath='{.data.password}' | base64 -d; echo

# Ouvrir http://localhost:3001/d/taskflow, utilisateur : admin
kubectl -n monitoring port-forward svc/grafana 3001:80
```

Créer du trafic depuis un autre terminal, avec les clients de test démarrés :

```bash
kubectl -n taskflow exec client-autorise -- sh -c 'for i in $(seq 500); do wget -qO- http://taskflow-api/tasks > /dev/null; done'
```

Seul Prometheus peut lire les métriques. Cette commande doit échouer, même depuis le client autorisé :

```bash
kubectl -n taskflow exec client-autorise -- wget -qO- -T 5 http://taskflow-api-metrics:9464/metrics
```

### Nettoyer

```bash
kind delete cluster --name taskflow
```

Cette commande supprime le cluster et ses données.

### Limites connues

Un seul nœud, une seule base sans sauvegarde, ni Ingress ni TLS. Les secrets passent par des variables d'environnement et les images ne sont pas figées par empreinte.
