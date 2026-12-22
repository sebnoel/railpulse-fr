#!/usr/bin/env bash
set -e

# --- CONFIGURATION ---
APP_NAME="Hassan Cehef"
SUPPORT_EMAIL="leonsoft.support@gmail.com"
# ---------------------

mkdir -p docs

cat > docs/privacy.html <<EOF
<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Politique de confidentialité — ${APP_NAME}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #0b1628; color: #f1f5f9; margin: 0; padding: 40px 20px; line-height: 1.65; }
    .container { max-width: 760px; margin: 0 auto; background: #132238; padding: 36px; border-radius: 16px; border: 1px solid #1e3a5f; }
    h1 { color: #38bdf8; margin-top: 0; font-size: 1.8rem; }
    h2 { color: #e2e8f0; margin-top: 28px; font-size: 1.2rem; border-bottom: 1px solid #1e3a5f; padding-bottom: 6px; }
    p, li { color: #cbd5e1; }
    a { color: #38bdf8; text-decoration: none; }
    a:hover { text-decoration: underline; }
    .updated { font-size: 0.9rem; color: #94a3b8; margin-bottom: 24px; }
    footer { margin-top: 36px; font-size: 0.85rem; color: #94a3b8; border-top: 1px solid #1e3a5f; padding-top: 16px; }
  </style>
</head>
<body>
  <div class="container">
    <h1>Politique de confidentialité — ${APP_NAME}</h1>
    <p class="updated">Dernière mise à jour : décembre 2026</p>

    <p>La protection de votre vie privée est une priorité. La présente politique explique comment l'application <strong>${APP_NAME}</strong> traite vos données lors de son utilisation.</p>

    <h2>1. Données collectées</h2>
    <p>L'application <strong>${APP_NAME}</strong> est conçue pour respecter votre vie privée :</p>
    <ul>
      <li><strong>Aucune donnée personnelle collectée :</strong> nous ne collectons ni nom, ni adresse e-mail, ni numéro de téléphone, ni identifiant publicitaire.</li>
      <li><strong>Aucun compte requis :</strong> vous utilisez l'application librement sans inscription.</li>
      <li><strong>Aucun suivi publicitaire (tracking) :</strong> aucune donnée n'est vendue, louée ou partagée avec des régies publicitaires ou des courtiers en données.</li>
    </ul>

    <h2>2. Localisation</h2>
    <p>Si vous autorisez l'accès à votre position sur votre appareil, celle-ci est utilisée <strong>uniquement localement</strong> sur votre téléphone afin de centrer la carte sur les gares ou les trains proches de vous. Votre position n'est ni enregistrée sur un serveur, ni transmise à des tiers.</p>

    <h2>3. Données ferroviaires et services tiers</h2>
    <p>Pour afficher les horaires, les voies, les retards et la position estimée des trains en temps réel, l'application interroge des flux de données publiques ferroviaires (Open Data). Ces requêtes techniques ne contiennent aucune information permettant de vous identifier personnellement.</p>

    <h2>4. Notifications</h2>
    <p>Si vous activez les alertes pour suivre un train, les notifications sont gérées via le service standard d'Apple (APNs) uniquement pour vous informer de l'état de votre trajet (retard, changement de voie, perturbation).</p>

    <h2>5. Conservation et sécurité</h2>
    <p>Vos préférences (favoris, trains suivis, réglages) sont stockées localement sur votre appareil et supprimées automatiquement si vous désinstallez l'application.</p>

    <h2>6. Vos droits (RGPD)</h2>
    <p>Conformément au Règlement Général sur la Protection des Données (RGPD), vous disposez d'un droit d'accès, de rectification et de suppression de vos données. Comme l'application ne stocke aucune donnée personnelle sur nos serveurs, vous gardez un contrôle total directement depuis les réglages de votre appareil.</p>

    <h2>7. Contact</h2>
    <p>Pour toute question concernant cette politique de confidentialité, vous pouvez nous écrire à :<br>
    <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a></p>

    <footer>
      <a href="support.html">Page de support</a> • © 2026 ${APP_NAME}
    </footer>
  </div>
</body>
</html>
EOF

# Upload sur GitHub et affichage de l'URL
REMOTE_URL=$(git config --get remote.origin.url || echo "")
if [ -n "$REMOTE_URL" ]; then
  CLEAN_PATH=$(echo "$REMOTE_URL" | sed -E 's#(git@github.com:|https://github.com/)##; s#\.git$##')
  OWNER=$(echo "$CLEAN_PATH" | cut -d'/' -f1)
  REPO=$(echo "$CLEAN_PATH" | cut -d'/' -f2)
  BRANCH=$(git rev-parse --abbrev-ref HEAD)

  git add docs/privacy.html
  git commit -m "docs: add French privacy policy page" || true
  git push origin "$BRANCH"

  if command -v gh &> /dev/null; then
    gh api "repos/${OWNER}/${REPO}/pages" --method POST \
      -f source="{\"branch\":\"${BRANCH}\",\"path\":\"/docs\"}" 2>/dev/null || true
  else
    echo "ℹ️ Si ce n'est pas déjà fait, active GitHub Pages : Settings > Pages > Branch: ${BRANCH}, Folder: /docs"
  fi

  echo ""
  echo "========================================================"
  echo "🔒 URL de confidentialité (Privacy Policy URL) à coller"
  echo "   dans App Store Connect :"
  echo "   https://${OWNER}.github.io/${REPO}/privacy.html"
  echo "========================================================"
else
  echo "⚠️ Aucun dépôt GitHub ('origin') détecté. Le fichier a été créé dans ./docs/privacy.html"
fi
