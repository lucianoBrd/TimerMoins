# TimerPlus — PWA locale

Reconstruction web personnelle de l’application **TimerPlus 1.8.5** installée sur cet ordinateur, examinée avec **REA et Ghidra 12.1.4**, puis comparée à son interface native. Aucun compte, serveur distant ou dépendance npm n’est nécessaire.

## Lancer

Double-cliquer sur **TimerPlus.command**, ou depuis ce dossier :

```sh
npm run build
npm run preview
```

Ouvrir **http://127.0.0.1:4173** dans Chrome. Cliquer sur **Installer TimerPlus** dans la barre d’adresse, ou utiliser **Plus → Installer l’application**. Attendre que l’onglet Plus affiche **Disponible hors connexion**. Après cette première ouverture, les écrans, polices et sons restent disponibles avec le serveur arrêté. Les données sont liées à cette adresse et à ce navigateur ; conserver le même port.

Le serveur écoute uniquement sur `127.0.0.1`. Aucun hébergement n’a été créé. Le dossier `dist/` peut aussi être servi par un serveur statique HTTPS ou localhost ; l’ouverture directe de `index.html` avec `file://` ne permet pas une PWA.

## Fonctionnalités

- **Tabata** : préparation, exercice, repos, rounds, cycles, repos entre cycles et récupération. Préréglage observé : **09:50**.
- **Rounds** : préparation, exercice, repos, nombre de rounds et récupération. Préréglage observé : **03:20**.
- **Chronomètre** : préparation, décompte puis temps croissant et signal périodique. Préréglage observé : préparation **5 s**, signal chaque **10 s**.
- Démarrage, pause, reprise, réinitialisation avec confirmation ; pause au changement d’onglet ; temps calculé avec des horodatages, conservé au rechargement.
- Durées et couleurs par intervalle ; minuteurs nommés enregistrés, modification, sélection, réorganisation et suppression.
- 14 effets sonores originaux, volume, guidage vocal français, cliquetis, vibration, flash caméra et écran selon les capacités disponibles, couleurs pâles et trois formats de temps.
- Polices Bebas et icône extraites de l’application, navigation et écrans adaptés au portrait et au paysage.
- Installation PWA, cache intégral hors ligne, conservation locale, export/import JSON dans **Plus → À propos et aide**.
- Raccourcis : **Espace** pour démarrer/pause/reprise, **R** pour proposer une réinitialisation.

## Limites du navigateur

Les sons et le guidage ne sont pas garantis si le navigateur suspend la PWA en arrière-plan, après fermeture ou écran verrouillé. Le temps exact est recalculé à la réouverture. Le maintien de l’écran allumé est demandé pendant l’entraînement lorsque l’API Wake Lock est disponible.

Les voix dépendent du système et certaines nécessitent Internet. La vibration et la torche exigent du matériel et des API compatibles ; la torche se réactive explicitement après fermeture. Le réglage ducking réduit nos propres sons pendant la voix : une page web ne peut pas modifier le volume des autres applications. La rotation choisit la disposition du contenu ; elle ne force pas l’orientation du système.

L’intégration Apple Watch/Health, StoreKit, la gestion audio inter-applications et les achats natifs ne sont pas des API web équivalentes. Cette version indépendante donne directement accès aux minuteurs. La rubrique Note ouvre la fiche App Store de l’original ; les retours sur cette reconstruction se composent et se partagent par le navigateur, sans envoyer automatiquement un message à son éditeur.

## Développement et vérification

```sh
npm run dev       # fichiers sources, sans génération du service worker
npm test          # tests du moteur et des sauvegardes
npm run build    # dist/ avec service worker et cache versionné
```

Les vérifications navigateur comprennent Chrome sur ordinateur, une prévisualisation tablette/iPhone SE, le rechargement avec le serveur arrêté et trois scénarios REA isolés. Voir [le rapport et les preuves](docs/ANALYSE.md).

`public/` contient la PWA, `scripts/` le build et le serveur, `tests/` les tests. `scripts/extract-assets.py` reproduit l’extraction depuis l’application locale. La provenance et les empreintes de chaque ressource sont conservées dans `public/assets/catalog.json`.

Les ressources de l’application d’origine restent attribuées à leurs titulaires. Ce projet est une reconstruction personnelle indépendante, sans affiliation à l’éditeur de TimerPlus.
