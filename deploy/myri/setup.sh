#!/usr/bin/env bash
# Installation guidée de Myri (essai gratuit et location) : remplit deploy/myri/.env en posant des questions.
# Les secrets se tapent sans s'afficher et ne sont jamais écrits à l'écran ni dans l'historique.
# On peut le relancer quand on veut : Entrée garde la valeur déjà enregistrée.
#
#   cd /home/sousa/sousa-group-one && bash deploy/myri/setup.sh
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."

ENV_FILE=deploy/myri/.env
EXAMPLE=deploy/myri/.env.example
REAL_ENV=deploy/local/.env
COMPOSE="docker compose -f deploy/myri/docker-compose.yml --profile tunnel"

[ -f "$ENV_FILE" ] || cp "$EXAMPLE" "$ENV_FILE"
chmod 600 "$ENV_FILE"

# The value of KEY in FILE, as written (empty when missing).
get_value() { awk -v k="$1" 'index($0, k "=") == 1 { print substr($0, length(k) + 2); exit }' "${2:-$ENV_FILE}"; }

# Writes KEY=VALUE into the .env file. The value goes through the environment, never on a command line.
set_value() {
  KEY="$1" VALUE="$2" awk 'BEGIN { k = ENVIRON["KEY"]; v = ENVIRON["VALUE"] }
    index($0, k "=") == 1 { if (!done) print k "=" v; done = 1; next }
    { print }
    END { if (!done) print k "=" v }' "$ENV_FILE" >"$ENV_FILE.tmp"
  cat "$ENV_FILE.tmp" >"$ENV_FILE"
  rm -f "$ENV_FILE.tmp"
}

# Free text (names, addresses) is kept inside double quotes, without the characters Docker would interpret.
quoted() { printf '"%s"' "$(printf '%s' "$1" | tr -d '"\\$`\r\n')"; }
unquoted() { local v="$1"; v="${v#\"}"; v="${v%\"}"; printf '%s' "$v"; }

placeholder() { case "$1" in "" | *votre-site* | *votre-domaine* | *example*) return 0 ;; *) return 1 ;; esac; }

# ask KEY "Question" [check] [default] — visible answer; Entrée keeps the current value.
ask() {
  local key="$1" question="$2" check="${3:-}" default="${4:-}" current answer
  current="$(unquoted "$(get_value "$key")")"
  placeholder "$current" && current="$default"
  while true; do
    if [ -n "$current" ]; then
      read -rp "$question [$current] : " answer || { echo; return 0; }
      answer="${answer:-$current}"
    else
      read -rp "$question : " answer || { echo; return 0; }
    fi
    answer="$(printf '%s' "$answer" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')"
    if [ -z "$answer" ]; then
      echo "  → laissé vide pour l'instant (vous pourrez relancer ce script)."
      return 0
    fi
    if [ -z "$check" ] || "$check" "$answer"; then
      REPLY="$answer"
      return 0
    fi
  done
}

# ask_secret KEY "Question" [check] — nothing is displayed; Entrée keeps the current value.
ask_secret() {
  local key="$1" question="$2" check="${3:-}" current answer
  current="$(get_value "$key")"
  while true; do
    if [ -n "$current" ]; then
      read -rsp "$question (déjà enregistré : Entrée pour le garder) : " answer || answer=""
    else
      read -rsp "$question (rien ne s'affiche quand vous tapez ou collez) : " answer || answer=""
    fi
    echo
    if [ -z "$answer" ]; then
      [ -n "$current" ] && echo "  → gardé." || echo "  → laissé vide pour l'instant."
      return 0
    fi
    answer="$(printf '%s' "$answer" | tr -d '[:space:]')"
    if [ -z "$check" ] || "$check" "$answer"; then
      set_value "$key" "$answer"
      echo "  → enregistré."
      return 0
    fi
  done
}

check_url() {
  local url="${1%/}"
  case "$url" in https://*.*) ;; *) echo "  L'adresse doit ressembler à https://app.myri.ch" && return 1 ;; esac
  case "$url" in *" "* | */*/*/*) echo "  Seulement l'adresse, sans espace ni chemin (pas de /essai à la fin)." && return 1 ;; esac
}
check_email() { printf '%s' "$1" | grep -Eq '^[^[:space:]@<>"]+@[^[:space:]@<>"]+\.[A-Za-z]{2,}$' || { echo "  Ce n'est pas une adresse e-mail valable." && return 1; }; }
check_token() { printf '%s' "$1" | grep -Eq '^[A-Za-z0-9._~+/=:-]{10,}$' || { echo "  Cela ne ressemble pas à la bonne valeur : recopiez-la depuis Cloudflare / le fournisseur." && return 1; }; }
# The console's password: typed twice, never displayed; Entrée keeps the current one. Without the
# characters Docker would read in a .env file.
ask_console_password() {
  local current first second
  current="$(get_value DEMO_CONSOLE_PASSWORD)"
  while true; do
    if [ -n "$current" ]; then
      read -rsp "Mot de passe de la console (déjà enregistré : Entrée pour le garder) : " first || first=""
    else
      read -rsp "Mot de passe de la console, 12 caractères au moins (rien ne s'affiche) : " first || first=""
    fi
    echo
    if [ -z "$first" ]; then
      [ -n "$current" ] && echo "  → gardé." || echo "  → laissé vide pour l'instant : pas de console."
      return 0
    fi
    if [ "${#first}" -lt 12 ]; then
      echo "  Au moins 12 caractères."
      continue
    fi
    case "$first" in
      *[[:space:]]* | *[\"\'\\\$\`]*)
        echo "  Sans espace, guillemet, barre oblique inverse, dollar ni accent grave."
        continue
        ;;
    esac
    read -rsp "Retapez-le pour confirmer : " second || second=""
    echo
    if [ "$first" != "$second" ]; then
      echo "  Les deux ne sont pas identiques : recommencez."
      continue
    fi
    set_value DEMO_CONSOLE_PASSWORD "$first"
    echo "  → enregistré."
    return 0
  done
}
check_gmail_pass() { printf '%s' "$1" | grep -Eq '^[A-Za-z0-9]{8,}$' || { echo "  Le mot de passe d'application Gmail fait 16 lettres (les espaces sont enlevés tout seuls)." && return 1; }; }

echo
echo "=== Myri : réglages (fichier $ENV_FILE) ==="
echo "Appuyez sur Entrée pour garder la valeur proposée entre crochets."
echo

# 1. The three internal secrets: generated once. The database password must never change afterwards.
for key in DEMO_POSTGRES_PASSWORD JWT_SECRET DEMO_SECRET; do
  if [ -z "$(get_value "$key")" ]; then
    if [ "$key" = DEMO_POSTGRES_PASSWORD ]; then set_value "$key" "$(openssl rand -hex 24)"; else set_value "$key" "$(openssl rand -hex 32)"; fi
    echo "✔ $key créé automatiquement."
  fi
done

# 2. Address, name and who offers the trial.
echo
echo "— L'adresse et les pages légales —"
ask DEMO_PUBLIC_URL "Adresse de Myri sur Internet (ex. https://app.myri.ch)" check_url
if [ -n "${REPLY:-}" ]; then
  url="${REPLY%/}"
  set_value DEMO_PUBLIC_URL "$url"
fi
REPLY=""
ask DEMO_BRAND "Nom de la plateforme (affiché aux essais et aux clients sans nom propre)" "" "Myri"
[ -n "$REPLY" ] && set_value DEMO_BRAND "$(quoted "$REPLY")"
REPLY=""
ask DEMO_LEGAL_NAME "Nom officiel de votre entreprise (ex. Sousa Group Sàrl)"
[ -n "$REPLY" ] && set_value DEMO_LEGAL_NAME "$(quoted "$REPLY")"
REPLY=""
ask DEMO_LEGAL_ADDRESS "Adresse postale de l'entreprise (ex. Rue de la Gare 1, 1000 Lausanne)"
[ -n "$REPLY" ] && set_value DEMO_LEGAL_ADDRESS "$(quoted "$REPLY")"
REPLY=""
ask DEMO_CONTACT_EMAIL "Adresse e-mail de contact affichée aux visiteurs" check_email
[ -n "$REPLY" ] && set_value DEMO_CONTACT_EMAIL "$REPLY"
REPLY=""

# 3. The owner's console (/console).
echo
echo "— La console du propriétaire (modules, formules, nom et logo des clients) —"
ask_console_password

# 4. The mailbox that sends the confirmation links.
echo
echo "— La boîte e-mail qui envoie les liens de confirmation (Gmail conseillé) —"
ask DEMO_MAIL_USER "Adresse Gmail qui envoie les e-mails" check_email
[ -n "$REPLY" ] && set_value DEMO_MAIL_USER "$REPLY"
REPLY=""
ask_secret DEMO_MAIL_PASS "Mot de passe d'application Gmail (16 lettres)" check_gmail_pass

# 5. Cloudflare: robot check and tunnel.
echo
echo "— Cloudflare —"
ask TURNSTILE_SITE_KEY "Turnstile : Site Key (clé publique, elle peut s'afficher)" check_token
[ -n "$REPLY" ] && set_value TURNSTILE_SITE_KEY "$REPLY"
REPLY=""
ask_secret TURNSTILE_SECRET "Turnstile : Secret Key" check_token
ask_secret DEMO_TUNNEL_TOKEN "Jeton du tunnel « myri »" check_token

# 6. The AI assistant of the spaces.
echo
ai_daily="$(unquoted "$(get_value DEMO_AI_DAILY)")"
echo "— L'assistant IA dans Myri (limité à ${ai_daily:-20} demandes par jour et par entreprise) —"
ai_keys="AI_API_URL AI_API_KEY OPENAI_API_KEY AI_MODEL AI_FALLBACK_MODEL AI_REASONING_EFFORT"
real_has_ai=""
if [ -r "$REAL_ENV" ] && { [ -n "$(get_value AI_API_KEY "$REAL_ENV")" ] || [ -n "$(get_value OPENAI_API_KEY "$REAL_ENV")" ]; }; then real_has_ai=1; fi
if [ -n "$(get_value AI_API_KEY)$(get_value OPENAI_API_KEY)" ]; then echo "(Une clé IA est déjà enregistrée pour Myri.)"; fi
echo "  1) Reprendre les réglages IA de votre application ($REAL_ENV)${real_has_ai:+ — conseillé}"
echo "  2) Taper une autre clé, réservée à Myri"
echo "  3) Pas d'IA dans Myri"
echo "  Entrée) Ne rien changer"
read -rp "Votre choix : " choice || choice=""
case "$choice" in
  1)
    if [ -z "$real_has_ai" ]; then
      echo "  Aucune clé IA trouvée dans $REAL_ENV : rien n'a été copié."
    else
      for key in $ai_keys; do set_value "$key" "$(get_value "$key" "$REAL_ENV")"; done
      echo "  → réglages IA copiés (sans les afficher)."
    fi
    ;;
  2)
    echo "  Fournisseur : 1) OpenAI   2) Google Gemini"
    read -rp "  Votre choix [1] : " provider || provider=""
    if [ "$provider" = 2 ]; then
      set_value AI_API_URL "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"
      set_value AI_MODEL "gemini-3.5-flash-lite"
      set_value AI_FALLBACK_MODEL "gemini-3.1-flash-lite"
      set_value AI_REASONING_EFFORT ""
    else
      set_value AI_API_URL "https://api.openai.com/v1/chat/completions"
      set_value AI_MODEL "gpt-6-luna"
      set_value AI_FALLBACK_MODEL ""
      set_value AI_REASONING_EFFORT "none"
    fi
    set_value OPENAI_API_KEY ""
    ask_secret AI_API_KEY "  Clé de l'API" check_token
    ;;
  3)
    for key in $ai_keys; do set_value "$key" ""; done
    echo "  → pas d'IA : l'assistant donne des réponses simples."
    ;;
esac

# 7. Summary, without any value.
echo
echo "=== Résumé (les valeurs ne sont pas affichées) ==="
missing=0
line() {
  local key="$1" label="$2" required="$3" value
  value="$(unquoted "$(get_value "$key")")"
  if placeholder "$value"; then
    if [ "$required" = 1 ]; then echo "  ✘ $label : à remplir"; missing=$((missing + 1)); else echo "  · $label : vide (facultatif)"; fi
  else
    echo "  ✔ $label"
  fi
}
line DEMO_POSTGRES_PASSWORD "Mot de passe de la base de Myri" 1
line JWT_SECRET "Secret des connexions" 1
line DEMO_SECRET "Secret des cookies" 1
line DEMO_PUBLIC_URL "Adresse de Myri" 1
line DEMO_LEGAL_NAME "Nom officiel de l'entreprise" 1
line DEMO_LEGAL_ADDRESS "Adresse postale" 0
line DEMO_CONTACT_EMAIL "E-mail de contact" 1
line DEMO_MAIL_USER "Adresse Gmail d'envoi" 1
line DEMO_MAIL_PASS "Mot de passe d'application Gmail" 1
line TURNSTILE_SITE_KEY "Turnstile Site Key" 1
line TURNSTILE_SECRET "Turnstile Secret Key" 1
line DEMO_TUNNEL_TOKEN "Jeton du tunnel" 1
line DEMO_CONSOLE_PASSWORD "Mot de passe de la console" 0
if [ -n "$(get_value AI_API_KEY)$(get_value OPENAI_API_KEY)" ]; then echo "  ✔ Assistant IA"; else echo "  · Assistant IA : désactivé"; fi
echo

if [ "$missing" -gt 0 ]; then
  echo "Il manque $missing réglage(s). Relancez « bash $0 » quand vous les avez."
  exit 0
fi

echo "Tout est rempli."
read -rp "Démarrer (ou mettre à jour) Myri maintenant ? [o/N] : " start || start=""
case "$start" in
  o | O | oui | Oui | OUI)
    $COMPOSE up -d --build
    $COMPOSE ps
    echo
    echo "Dans quelques secondes : $(unquoted "$(get_value DEMO_PUBLIC_URL)")/essai (inscription)"
    if [ -n "$(get_value DEMO_CONSOLE_PASSWORD)" ]; then echo "et $(unquoted "$(get_value DEMO_PUBLIC_URL)")/console (votre console)."; fi
    ;;
  *)
    echo "Pour démarrer plus tard :"
    echo "  $COMPOSE up -d --build"
    ;;
esac
