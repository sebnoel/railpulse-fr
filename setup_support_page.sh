#!/usr/bin/env bash
set -e

# --- CONFIGURATION ---
APP_NAME="Hassan Cehef"
SUPPORT_EMAIL="contact@tondomaine.com"   # <-- Mets ton vrai email ici
# ---------------------

mkdir -p docs

# 1. Créer la page de support (exigée par Apple)
cat > docs/support.html <<EOF
<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Support — ${APP_NAME}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #0b1628; color: #f1f5f9; margin: 0; padding: 40px 20px; line-height: 1.6; }
    .container { max-width: 720px; margin: 0 auto; background: #132238; padding: 32px; border-radius: 16px; border: 1px solid #1e3a5f; }
    h1 { color: #38bdf8; margin-top: 0; }
    h2 { color: #e2e8f0; margin-top: 28px; font-size: 1.2rem; }
    a { color: #38bdf8; text-decoration: none; }
    a:hover { text-decoration: underline; }
    .contact-box { background: #0f1c30; padding: 16px 20px; border-radius: 10px; border-left: 4px solid #38bdf8; margin: 20px 0; }
    footer { margin-top: 32px; font-size: 0.85rem; color: #94a3b8; border-top: 1px solid #1e3a5f; padding-top: 16px; }
  </style>
</head>
<body>
  <div class="container">
    <h1>Support — ${APP_NAME}</h1>
    <p>Bienvenue sur la page d'assistance de l'application <strong>${APP_NAME}</strong> (suivi en temps réel des trains en France).</p>

    <div class="contact-box">
      <strong>Nous contacter :</strong><br>
      Email : <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a><br>
      Nous répondons généralement sous 48 heures ouvrées.
    </div>

    <h2>Questions fréquentes (FAQ)</h2>
    <p><strong>La position des trains est-elle issue d'un GPS ?</strong><br>
    Non. En France, les données publiques ferroviaires ne fournissent pas de coordonnées GPS directes. La position affichée est estimée le long de la voie à partir des horaires théoriques et des retards signalés en temps réel.</p>

    <p><strong>Un train ou une gare n'apparaît pas / erreur d'affichage ?</strong><br>
    Vérifiez votre connexion internet et essayez de rafraîchir la carte. Si le problème persiste, envoyez-nous le numéro du train ou le nom de la gare par email.</p>

    <p><strong>Comment signaler un bug ou proposer une amélioration ?</strong><br>
    Écrivez-nous à <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a> en précisant votre modèle d'iPhone et la version de l'application.</p>

    <footer>
      <a href="privacy.html">Politique de confidentialité</a> • © 2026 ${APP_NAME}
    </footer>
  </div>
</body>
</html>
EOF

# 2. Créer la page d'accueil et la politique de confidentialité
cp docs/support.html docs/index.html

cat > docs/privacy.html <<EOF
<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Politique de confidentialité — ${APP_NAME}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #0b1628; color: #f1f5f9; margin: 0; padding: 40px 20px; line-height: 1.6; }
    .container { max-width: 720px; margin: 0 auto; background: #132238; padding: 32px; border-radius: 16px; border: 1px solid #1e3a5f; }
    h1, h2 { color: #38bdf8; }
    a { color: #38bdf8; }
  </style>
</head>
<body>
  <div class="container">
    <h1>Politique de confidentialité — ${APP_NAME}</h1>
    <p><em>Dernière mise à jour : décembre 2026</em></p>
    <h2>Données collectées</h2>
    <p>L'application ${APP_NAME} ne collecte ni ne revend aucune donnée personnelle à des fins publicitaires ou de suivi.</p>
    <h2>Contact</h2>
    <p>Pour toute question relative à la confidentialité : <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a></p>
    <p><a href="support.html">← Retour au support</a></p>
  </div>
</body>
</html>
EOF

# 3. Récupérer l'URL du dépôt GitHub et calculer les URLs GitHub Pages
REMOTE_URL=$(git config --get remote.origin.url || echo "")
if [ -n "$REMOTE_URL" ]; then
  # Gère HTTPS et SSH (git@github.com:user/repo.git)
  CLEAN_PATH=$(echo "$REMOTE_URL" | sed -E 's#(git@github.com:|https://github.com/)##; s#\.git$##')
  OWNER=$(echo "$CLEAN_PATH" | cut -d'/' -f1)
  REPO=$(echo "$CLEAN_PATH" | cut -d'/' -f2)
  BRANCH=$(git rev-parse --abbrev-ref HEAD)

  # Commit & push
  git add docs/
  git commit -m "docs: add App Store support and privacy pages" || true
  git push origin "$BRANCH"

  # Tenter d'activer GitHub Pages automatiquement via GitHub CLI si installé
  if command -v gh &> /dev/null; then
    echo "🚀 Activation de GitHub Pages via gh..."
    gh api "repos/${OWNER}/${REPO}/pages" --method POST \
      -f source="{\"branch\":\"${BRANCH}\",\"path\":\"/docs\"}" 2>/dev/null \
      || echo "ℹ️ GitHub Pages est peut-être déjà activé."
  else
    echo "ℹ️ Active GitHub Pages manuellement : GitHub > Settings > Pages > Branch: ${BRANCH}, Folder: /docs"
  fi

  echo ""
  echo "========================================================"
  echo "✅ URL de Support à coller dans App Store Connect :"
  echo "   https://${OWNER}.github.io/${REPO}/support.html"
  echo ""
  echo "🔒 URL de Confidentialité (Privacy Policy) :"
  echo "   https://${OWNER}.github.io/${REPO}/privacy.html"
  echo "========================================================"
else
  echo "⚠️ Aucun dépôt distant GitHub ('origin') détecté. Les fichiers ont été créés dans ./docs/"
fi
