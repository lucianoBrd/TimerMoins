#!/bin/zsh -l
set -e
timerplus_project="${0:A:h}"
cd "$timerplus_project"
if ! command -v node >/dev/null 2>&1 && [ -s "$HOME/.nvm/nvm.sh" ]; then
  source "$HOME/.nvm/nvm.sh"
fi
if ! command -v node >/dev/null 2>&1; then
  print 'Node.js est nécessaire pour démarrer le serveur local.'
  read -r '?Appuie sur Entrée pour fermer.'
  exit 1
fi
node scripts/build.mjs
print ''
print 'TimerPlus : http://127.0.0.1:4173'
print 'Ouvre cette adresse dans Chrome, puis clique sur Installer.'
print 'Garde cette fenêtre ouverte pendant la première installation.'
print 'Ctrl+C arrête le serveur. La PWA déjà installée reste disponible hors ligne.'
print ''
node scripts/serve.mjs dist 4173
