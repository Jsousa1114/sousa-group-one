# « Essai gratuit » — l’espace d’essai public

Une deuxième installation de l’application, à part : vos clients ouvrent eux-mêmes un essai de
14 jours sur une adresse comme `https://essai.votre-site.ch`, avec des exemples de leur métier, et
créent les comptes de leurs employés.

- **Séparé de l’application réelle** : sa propre base de données, son propre réseau Docker, ses
  propres secrets. Les vraies données ne sont pas atteignables depuis l’essai.
- **Une base de données par entreprise** inscrite.
- **Rien ne sort** : e-mails simulés ; SMS, WhatsApp, téléphone, boîte mail, webhooks et
  connecteurs désactivés. Seuls partent l’e-mail de confirmation et le rappel avant la fin.
- **Limites** : 14 jours, 15 comptes par essai, 20 demandes d’IA par jour et par entreprise,
  100 essais en même temps, 3 inscriptions par jour depuis une même connexion.
- **Effacement automatique** : rappel par e-mail 2 jours avant la fin, puis tout est supprimé.

## Ce qu’il faut avant de commencer

1. **L’adresse** de l’essai, par exemple `essai.votre-site.ch` (un sous-domaine de votre site,
   géré par Cloudflare).
2. **Une boîte e-mail** qui envoie les liens de confirmation (par exemple une adresse Gmail avec un
   « mot de passe d’application »).
3. **Cloudflare Turnstile** (gratuit, anti-robots) : Cloudflare → Turnstile → *Add widget* pour
   l’adresse de l’essai. Vous obtenez une *Site Key* et une *Secret Key*.
4. **Un tunnel Cloudflare à part** pour l’essai : Cloudflare Zero Trust → Networks → Tunnels →
   *Create a tunnel* (nom : `sgo-essai`), type *Cloudflared*. Gardez le jeton (*token*). Dans
   *Public Hostname* : sous-domaine `essai`, votre domaine, service `HTTP` → `demo:3100`.

Ces secrets ne s’écrivent que dans le fichier `deploy/demo/.env` sur le serveur, jamais ailleurs.

## Installation sur le serveur

```bash
cd /home/sousa/sousa-group-one
git pull
cp deploy/demo/.env.example deploy/demo/.env
chmod 600 deploy/demo/.env
# Trois secrets générés automatiquement (rien ne s’affiche) :
sed -i "s|^DEMO_POSTGRES_PASSWORD=.*|DEMO_POSTGRES_PASSWORD=$(openssl rand -hex 24)|; s|^JWT_SECRET=.*|JWT_SECRET=$(openssl rand -hex 32)|; s|^DEMO_SECRET=.*|DEMO_SECRET=$(openssl rand -hex 32)|" deploy/demo/.env
nano deploy/demo/.env
```

Dans `nano`, remplissez : `DEMO_PUBLIC_URL`, `DEMO_CONTACT_EMAIL`, `DEMO_MAIL_USER`,
`DEMO_MAIL_PASS`, `DEMO_MAIL_FROM`, `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET`, `DEMO_TUNNEL_TOKEN`
(et, si vous voulez l’assistant IA dans les essais, `AI_API_URL`, `AI_API_KEY`, `AI_MODEL`).
Enregistrez avec `Ctrl+O`, `Entrée`, puis quittez avec `Ctrl+X`.

Puis démarrez :

```bash
docker compose -f deploy/demo/docker-compose.yml --profile tunnel up -d --build
docker compose -f deploy/demo/docker-compose.yml ps
```

Ouvrez `https://essai.votre-site.ch/essai` : la page d’inscription doit s’afficher. Sur votre site,
mettez un bouton « Essai gratuit » vers cette adresse.

## Ensuite

- **Mise à jour** (après chaque nouvelle version) :
  `git pull && docker compose -f deploy/demo/docker-compose.yml --profile tunnel up -d --build`
- **Journal** : `docker compose -f deploy/demo/docker-compose.yml logs --tail 50 demo`
- **Arrêter l’essai** (les essais en cours sont gardés) :
  `docker compose -f deploy/demo/docker-compose.yml --profile tunnel down`
- **Tout supprimer**, y compris tous les essais :
  `docker compose -f deploy/demo/docker-compose.yml --profile tunnel down -v`

Les pages « Confidentialité » (`/confidentialite`) et « Conditions de l’essai » (`/conditions`)
sont des projets de texte : faites-les relire avant la mise en ligne (fichiers
`demo/confidentialite.html` et `demo/conditions.html`).

Pour l’essayer sur votre ordinateur sans e-mail ni Turnstile : `DEMO_EMAIL_CHECK=off` et
`DEMO_CAPTCHA=off` dans `deploy/demo/.env` (jamais sur Internet).
