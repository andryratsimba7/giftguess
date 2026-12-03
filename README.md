# GiftGuess 🎁

Jeu de Noël à distance : chacun saisit un cadeau idéal, tout le monde devine à qui appartient chaque mot, puis révélation et classement.

- Joueurs : `/`
- Animateur (écran partagé) : `/host.html`, protégé par la variable d'environnement `HOST_KEY` (défaut `noel`, **à changer en ligne**)
- Points : +1 par bonne réponse, +1 au propriétaire pour chaque joueur qu'il a trompé

## Lancer en local
```
npm install
npm start   # http://localhost:3000
```

## Déployer sur Render (gratuit)
1. Pousser le dossier sur un dépôt GitHub personnel.
2. Render → New → Web Service → choisir le dépôt. Build : `npm install`, Start : `npm start`.
3. Ajouter la variable d'environnement `HOST_KEY` avec votre secret.
4. Partager l'URL `https://<nom>.onrender.com` aux joueurs. Ouvrez-la quelques minutes avant la réunion (le plan gratuit se met en veille).

L'état est en mémoire : un redéploiement ou un redémarrage réinitialise la partie.
# giftguess
