# Myri — l’application pour les autres entreprises

Myri, c’est votre application proposée à d’autres entreprises : d’abord en **essai gratuit**, puis
en **location** pour celles qui paient. Elle tourne à part de votre application à vous
(« Sousa Group One »), sur sa propre adresse, par exemple `https://app.myri.ch`.

- **Séparée de Sousa Group One** : son propre serveur de base de données, son propre réseau Docker,
  ses propres secrets, son propre tunnel. Vos vraies données ne sont pas atteignables depuis Myri.
- **Une base de données par entreprise** (un « espace »).
- **Mêmes mises à jour** : c’est le même code, chaque nouvelle version profite aussi à Myri.
- **Modules à la carte** : vous choisissez les modules de l’essai et, pour chaque entreprise, les
  siens (console du propriétaire, ci-dessous).
- **Deux formules** :
  - **Essai** : 14 jours, 15 comptes, rappel par e-mail 2 jours avant la fin, puis tout est effacé ;
  - **Client** (payant) : sans fin, 50 comptes, et **son propre nom et son propre logo** dans
    l’application à la place de Myri.
- **Rien ne sort** : e-mails simulés ; SMS, WhatsApp, téléphone, boîte mail, webhooks et
  connecteurs désactivés. Seuls partent l’e-mail de confirmation et le rappel avant la fin de l’essai.
  (Les envois réels pour les clients qui paient sont une prochaine étape.)

## La console du propriétaire

Adresse : `https://app.myri.ch/console`, avec le mot de passe de la console (12 caractères au
moins, choisi pendant l’installation). On y trouve :

- **Modules de l’essai gratuit** : cochez ce que voient les nouveaux essais (et les espaces réglés
  sur « comme l’essai »). La boîte mail, WhatsApp et le téléphone viendront plus tard.
- **Espaces** : chaque entreprise, sa formule, ses comptes, ses modules. Bouton **Gérer** :
  - passer un essai en **client** (ou l’inverse), prolonger un essai ;
  - le **nom** et le **logo** d’un client (PNG, JPEG ou WebP, 1 Mo au plus) ;
  - le nombre de comptes, les modules de cet espace ;
  - **suspendre** l’accès d’un client (ses données sont gardées) ;
  - supprimer un essai. Un espace client ne se supprime pas directement : repassez-le d’abord en
    essai (ses factures doivent être conservées 10 ans : exportez-les avec lui avant).

Sans mot de passe de console, la page `/console` n’existe pas.

## Ce qu’il faut avant de commencer

1. **L’adresse** de Myri, par exemple `app.myri.ch` : un domaine géré par Cloudflare (gratuit).
2. **Une boîte Gmail** qui envoie les liens de confirmation, avec la validation en deux étapes et un
   « mot de passe d’application » (Compte Google → Sécurité → Mots de passe des applications).
3. **Cloudflare Turnstile** (gratuit, anti-robots) : Cloudflare → Turnstile → *Add widget* pour
   l’adresse de Myri. Vous obtenez une *Site Key* et une *Secret Key*.
4. **Un tunnel Cloudflare à part** pour Myri : Cloudflare Zero Trust → Networks → Tunnels →
   *Create a tunnel* (nom : `myri`), type *Cloudflared*. Gardez le jeton (*token*). Dans
   *Public Hostname* : votre sous-domaine (par exemple `app`), votre domaine, service `HTTP` →
   `myri:3100`.
5. **Le nom officiel et l’adresse postale** de votre entreprise, et une **adresse e-mail de
   contact** : ils s’affichent sur les pages « Confidentialité » et « Conditions de l’essai ».

Ces secrets ne s’écrivent que dans le fichier `deploy/myri/.env` sur le serveur, jamais ailleurs
(ni par e-mail, ni dans une discussion).

## Installation sur le serveur

```bash
cd /home/sousa/sousa-group-one
git pull
bash deploy/myri/setup.sh
```

Le script pose les questions une par une et remplit `deploy/myri/.env` :

- il crée tout seul les trois secrets internes (mot de passe de la base, secrets des connexions) ;
- il demande le **mot de passe de la console** deux fois, sans l’afficher ;
- les secrets que vous collez (mot de passe Gmail, clé Turnstile, jeton du tunnel, clé IA) ne
  s’affichent pas pendant la saisie ;
- pour l’assistant IA, il peut **reprendre les réglages IA de votre application** (sans les
  afficher), utiliser une autre clé réservée à Myri, ou laisser Myri sans IA ;
- à la fin, il affiche ce qui est rempli ou manquant (sans aucune valeur), puis propose de démarrer.

On peut le relancer quand on veut : `Entrée` garde la valeur déjà enregistrée.

Démarrage à la main, si besoin :

```bash
docker compose -f deploy/myri/docker-compose.yml --profile tunnel up -d --build
docker compose -f deploy/myri/docker-compose.yml ps
```

Ouvrez `https://app.myri.ch/essai` : la page d’inscription doit s’afficher. Sur votre site, mettez
un bouton « Essai gratuit » vers cette adresse.

## Ensuite

- **Mise à jour** (après chaque nouvelle version) :
  `git pull && docker compose -f deploy/myri/docker-compose.yml --profile tunnel up -d --build`
- **Sauvegarde** de tous les espaces (avant une mise à jour, sur vos disques à vous) :
  `docker compose -f deploy/myri/docker-compose.yml exec -T myri-db pg_dumpall -U myri | gzip > myri-$(date +%F).sql.gz`
- **Journal** : `docker compose -f deploy/myri/docker-compose.yml logs --tail 50 myri`
- **Arrêter Myri** (les espaces sont gardés) :
  `docker compose -f deploy/myri/docker-compose.yml --profile tunnel down`

Les pages « Confidentialité » (`/confidentialite`) et « Conditions de l’essai » (`/conditions`)
reprennent le nom, l’adresse et l’e-mail de contact de `deploy/myri/.env`. Ce sont des projets de
texte (loi suisse sur la protection des données) : faites-les relire avant la mise en ligne
(fichiers `demo/confidentialite.html` et `demo/conditions.html`).

Avant de choisir définitivement le nom « Myri », vérifiez qu’il est libre comme marque
(swissreg.ch, et euipo.europa.eu pour l’Europe) et réservez le domaine.

Pour l’essayer sur votre ordinateur sans e-mail ni Turnstile : `DEMO_EMAIL_CHECK=off` et
`DEMO_CAPTCHA=off` dans `deploy/myri/.env` (jamais sur Internet).
