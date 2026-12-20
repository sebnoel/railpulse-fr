#!/usr/bin/env bash
set -e

# --- CONFIGURATION ---
SOURCE_IMAGE="./icon_source.jpg"   # Chemin vers ton image téléchargée
APP_NAME="Hassan Cehef"            # Nom affiché sous l'icône
# ---------------------

if [ ! -f "$SOURCE_IMAGE" ]; then
  echo "❌ Image introuvable : $SOURCE_IMAGE"
  echo "Place l'image à cet endroit ou modifie SOURCE_IMAGE dans update_app.sh."
  exit 1
fi

# 1. Trouver le dossier AppIcon.appiconset
APPICON_DIR=$(find . -type d -name "AppIcon.appiconset" | head -n 1)
if [ -z "$APPICON_DIR" ]; then
  echo "❌ Dossier AppIcon.appiconset introuvable dans le projet."
  exit 1
fi
echo "📁 Trouvé : $APPICON_DIR"

# 2. Convertir en PNG 1024x1024 opaque (outil natif macOS sips)
TMP_PNG="/tmp/appicon_1024.png"
sips -s format png -z 1024 1024 "$SOURCE_IMAGE" --out "$TMP_PNG" > /dev/null

# Supprimer tout canal alpha éventuel via Python (évite le rejet App Store Connect)
python3 - <<EOF
try:
    from PIL import Image
    img = Image.open("$TMP_PNG").convert("RGB")
    img.save("$APPICON_DIR/AppIcon-1024.png", "PNG")
except ImportError:
    import shutil
    shutil.copy("$TMP_PNG", "$APPICON_DIR/AppIcon-1024.png")
    print("⚠️ Pillow non installé : vérifie que l'image n'a pas de transparence.")
EOF
rm -f "$TMP_PNG"

# 3. Écrire le Contents.json (Single Size iOS)
cat > "$APPICON_DIR/Contents.json" <<'EOF'
{
  "images" : [
    {
      "filename" : "AppIcon-1024.png",
      "idiom" : "universal",
      "platform" : "ios",
      "size" : "1024x1024"
    }
  ],
  "info" : {
    "author" : "xcode",
    "version" : 1
  }
}
EOF
echo "✅ Icône 1024x1024 et Contents.json mis à jour."

# 4. Mettre à jour le nom affiché dans Info.plist (si trouvé)
INFO_PLIST=$(find . -maxdepth 4 -name "Info.plist" ! -path "*Pods*" ! -path "*build*" ! -path "*DerivedData*" | head -n 1)
if [ -n "$INFO_PLIST" ]; then
  /usr/libexec/PlistBuddy -c "Set :CFBundleDisplayName $APP_NAME" "$INFO_PLIST" 2>/dev/null \
    || /usr/libexec/PlistBuddy -c "Add :CFBundleDisplayName string $APP_NAME" "$INFO_PLIST"
  echo "✅ CFBundleDisplayName mis à jour dans $INFO_PLIST -> '$APP_NAME'"
else
  echo "⚠️ Info.plist non trouvé automatiquement. Pense à changer Display Name dans Xcode."
fi

echo "🎉 Terminé ! Il ne reste plus qu'à archiver et envoyer la build sur App Store Connect."
