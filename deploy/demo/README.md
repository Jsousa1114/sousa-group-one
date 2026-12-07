# « Essai gratuit » — l’espace d’essai public

Une deuxième installation de l’application, à part : vos clients ouvrent eux-mêmes un essai de
14 jours sur une adresse comme `https://essai.votre-domaine.ch`, avec des exemples de leur métier, et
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

1. **L’adresse** de l’essai, par exemple `essai.votre-domaine.ch` : un sous-domaine de votre
   domaine, géré par Cloudflare (gratuit).
2. **Une boîte Gmail** qui envoie les liens de confirmation, avec la validation en deux étapes et un
   « mot de passe d’application » (Compte Google → Sécurité → Mots de passe des applications).
3. **Cloudflare Turnstile** (gratuit, anti-robots) : Cloudflare → Turnstile → *Add widget* pour
   l’adresse de l’essai. Vous obtenez une *Site Key* et une *Secret Key*.
4. **Un tunnel Cloudflare à part** pour l’essai : Cloudflare Zero Trust → Networks → Tunnels →
   *Create a tunnel* (nom : `sgo-essai`), type *Cloudflared*. Gardez le jeton (*token*). Dans
   *Public Hostname* : sous-domaine `essai`, votre domaine, service `HTTP` → `demo:3100`.
5. **Le nom officiel et l’adresse postale** de votre entreprise, et une **adresse e-mail de
   contact** : ils s’affichent sur les pages « Confidentialité » et « Conditions de l’essai ».

Ces secrets ne s’écrivent que dans le fichier `deploy/demo/.env` sur le serveur, jamais ailleurs
(ni par e-mail, ni dans une discussion).

## Installation sur le serveur

```bash
cd /home/sousa/sousa-group-one
git pull
bash deploy/demo/setup.sh
```

Le script pose les questions une par une et remplit `deploy/demo/.env` :

- il crée tout seul les trois secrets internes (mot de passe de la base, secrets des connexions) ;
- les secrets que vous collez (mot de passe Gmail, clé Turnstile, jeton du tunnel, clé IA) ne
  s’affichent pas pendant la saisie ;
- pour l’assistant IA, il peut **reprendre les réglages IA de votre application** (sans les
  afficher), utiliser une autre clé réservée à l’essai, ou laisser l’essai sans IA ;
- à la fin, il affiche ce qui est rempli ou manquant (sans aucune valeur), puis propose de démarrer.

On peut le relancer quand on veut : `Entrée` garde la valeur déjà enregistrée.

Démarrage à la main, si besoin :

```bash
docker compose -f deploy/demo/docker-compose.yml --profile tunnel up -d --build
docker compose -f deploy/demo/docker-compose.yml ps
```

Ouvrez `https://essai.votre-domaine.ch/essai` : la page d’inscription doit s’afficher. Sur votre
site, mettez un bouton « Essai gratuit » vers cette adresse.

## Ensuite

- **Mise à jour** (après chaque nouvelle version) :
  `git pull && docker compose -f deploy/demo/docker-compose.yml --profile tunnel up -d --build`
- **Journal** : `docker compose -f deploy/demo/docker-compose.yml logs --tail 50 demo`
- **Arrêter l’essai** (les essais en cours sont gardés) :
  `docker compose -f deploy/demo/docker-compose.yml --profile tunnel down`
- **Tout supprimer**, y compris tous les essais :
  `docker compose -f deploy/demo/docker-compose.yml --profile tunnel down -v`

Les pages « Confidentialité » (`/confidentialite`) et « Conditions de l’essai » (`/conditions`)
reprennent le nom, l’adresse et l’e-mail de contact de `deploy/demo/.env`. Ce sont des projets de
texte (loi suisse sur la protection des données) : faites-les relire avant la mise en ligne
(fichiers `demo/confidentialite.html` et `demo/conditions.html`).

Pour l’essayer sur votre ordinateur sans e-mail ni Turnstile : `DEMO_EMAIL_CHECK=off` et
`DEMO_CAPTCHA=off` dans `deploy/demo/.env` (jamais sur Internet).
