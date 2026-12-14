/**
 * Note la localisation au-delà des mots : « bytes » devient « octets » (symbole
 * « o »). Le groupement des nombres (1 024 vs 1,024) est géré par `n()` via Intl,
 * pas ici.
 */
import { frMessages } from "cardano-tessera-respond-core";

import type { Messages } from "../en/respond";

const respond: Messages = {
  ...frMessages.respond,

  // --- Chaînes partagées que l'app formule autrement (elle a un portefeuille)
  ineligibleLead:
    "Elle n'est ouverte qu'aux rôles ci-dessous, et votre portefeuille connecté ne peut en revendiquer aucun ici. Voici ce que signifie chacun :",
  notClaimable: " Non revendicable dans un portefeuille de navigateur.",

  // --- Top-level navigation / progress ------------------------------------
  respondLabel: "Répondre",
  backToResults: "Retour aux résultats",
  submitting: "Envoi…",
  pinningRationale: "Épinglage de la justification…",

  // --- Submit progress steps ----------------------------------------------
  stepPin: "Épinglage de la justification sur IPFS",
  stepEncrypt: "Chiffrement par verrou temporel de vos réponses",
  stepSubmit: "Signature et envoi de la transaction",
  progressTitleSealed: "Scellement de votre réponse",
  progressTitlePublic: "Envoi de votre réponse",

  // --- Manual rationale validation problems -------------------------------
  ratProblemUriRequired: "Justification : l'URI du document est requise.",
  ratProblemHashBytes:
    "Justification : le hash doit faire 32 octets (64 caractères hex).",
  ratProblemHashHex: "Justification : le hash n'est pas un hexadécimal valide.",

  // --- Answers restored from an earlier visit ----------------------------
  restoredAnswers: "Vos réponses non envoyées ont été restaurées.",
  discardRestored: "Abandonner",

  // --- Unverified cancellation claim --------------------------------------
  cancelClaimLead: "Demande d'annulation non vérifiée.",
  cancelClaimBody:
    "Une annulation de ce sondage a été publiée mais n'a pas pu être vérifiée comme provenant du propriétaire ; elle est donc ignorée. Vous pouvez toujours répondre.",

  // --- Définition invalide (le widget n'en affiche jamais) ----------------
  untalliableTitle: "La définition de ce sondage est invalide",
  untalliableBody:
    "Sa définition on-chain n'est pas conforme à CIP-179 v5 (mauvaise version de spec, ou une contrainte interdite par la spec) : elle est donc non décomptable et aucun lecteur conforme ne la compte. Répondre gaspillerait des frais, l'envoi est donc désactivé.",

  // --- Connect prompt ------------------------------------------------------
  pageTitle: "Répondre : {title}",
  cliTitle: "DRep avec des clés en ligne de commande, ou DRep à script ?",
  cliIntro:
    "Répondez ici sans portefeuille : saisissez votre identifiant DRep, remplissez le sondage, et vous obtenez un fichier de métadonnées et les commandes cardano-cli pour le signer et le soumettre vous-même. Vos clés ne quittent jamais votre machine.",
  cliDrepLabel: "Identifiant DRep",
  cliDrepBad:
    "Ce n'est pas un identifiant DRep. Collez-le sous la forme drep1… ou le hash de clé de 56 caractères.",
  cliContinue: "Répondre sans portefeuille",
  cliCreate: "Créer le fichier pour cardano-cli",
  cliReadyTitle: "Votre réponse est prête à être signée",
  cliReadyBody:
    "Rien n'a encore été soumis. Elle compte une fois la transaction ci-dessous sur la chaîne, signée par votre clé DRep.",
  cliStepFile: "1. Enregistrez le fichier de métadonnées",
  cliDownload: "Télécharger {file}",
  cliCopyFile: "Copier le contenu du fichier",
  cliStepRun: "2. Construisez, signez et soumettez",
  cliRunHint:
    "Exécutez ces commandes à côté du fichier. Remplacez <TX_IN> et <PAYMENT_ADDRESS> par un UTxO et une adresse qui paient les frais, et indiquez vos clés de signature de paiement et de DRep.",
  cliCopyCommands: "Copier les commandes",
  cliEdit: "Modifier les réponses",
  cliAfter:
    "Une fois la transaction confirmée, votre cercle apparaît sur la page du sondage en quelques minutes.",
  cliReadyBodyScript:
    "Rien n'a encore été soumis. Elle compte une fois la transaction ci-dessous sur la chaîne, portant le script natif de votre DRep et signée par suffisamment de ses clés.",
  cliRunHintScript:
    "Un DRep à script se prouve par la présence de son script natif dans la transaction. cardano-cli n'attache qu'un script utilisé par la transaction : envoyez d'abord un peu d'ada à l'adresse du script (la première commande l'écrit dans un fichier), puis dépensez cette sortie comme <SCRIPT_TX_IN>. Enregistrez le script natif de votre DRep sous drep.script. Répétez --required-signer-hash et --signing-key-file pour chaque clé exigée par le script, et donnez à <SIGNATURES> ce nombre plus un pour la clé de paiement. <TX_IN> et <PAYMENT_ADDRESS> paient les frais. Un DRep à script Plutus ne peut pas répondre ainsi.",
  connectTitle: "Connectez un portefeuille pour répondre",
  connectBody:
    "Utilisez le bouton « Connecter un portefeuille » dans l'en-tête. L'éligibilité est vérifiée par rapport aux identifiants de votre portefeuille. Vous pouvez lire le sondage et ses résultats sans vous connecter.",

  // --- Vote deadline --------------------------------------------------------
  deadlinePassed:
    "Le vote s'est clos pendant que cette page était ouverte : une réponse envoyée maintenant serait exclue du dépouillement.",
  deadlineSoon:
    "Le vote se clôt dans environ {m} min. Envoyez maintenant, sinon votre réponse risque d'arriver trop tard.",

  // --- Labels-absent banner -----------------------------------------------
  labelsAbsentTitle: "Libellés de présentation indisponibles",
  labelsAbsentTextBefore: "Le document off-chain (",
  labelsAbsentTextMid:
    ") n'a pas pu être récupéré ou a échoué à sa vérification de hash ; les libellés des options sont donc affichés sous forme d'indices. ",
  labelsAbsentCanRespond: "Vous pouvez toujours répondre",
  labelsAbsentTextAfter:
    " : votre réponse référence des indices d'options, validés et comptabilisés normalement.",

  // --- Rationale section ---------------------------------------------------
  ratToggle: "Ajouter une justification",
  ratToggleHint: "Facultative, publiée avec votre réponse",
  technicalDetails: "Détails techniques",
  technicalDetailsHint: "Référence du sondage, charge on-chain",
  ratSourceLabel: "Source de la justification",
  ratModeWrite: "Rédiger et épingler",
  ratModeManual: "Coller l'ancre",
  ratDocUri: "URI du document",
  ratDocUriPlaceholder: "ipfs://… ou https://…",
  ratHashLabel: "Hash (blake2b-256, hex)",
  ratHashPlaceholder: "64 caractères hexadécimaux",
  ratManualHint:
    "Hébergez le document vous-même ; le hash le rend infalsifiable.",
  ratCount: "{used} / {max} caractères",
  ratWriteLabel: "Justification",
  ratWritePlaceholder: "Pourquoi vous avez répondu ainsi…",
  ratNoPinningBefore:
    "Aucun fournisseur IPFS n'est configuré. Ajoutez un jeton dans",
  ratSettingsLink: "Paramètres",
  ratNoPinningAfter:
    "pour épingler depuis ici, ou passez à « Coller l'ancre ».",
  ratHostHint:
    "À l'envoi, {org} publie ce texte sur IPFS et le relie à votre réponse. Il est public et ne peut plus être retiré ensuite. Informatif uniquement ; n'affecte jamais la validation ni les décomptes.",
  ratHostFailed: "La justification n'a pas pu être hébergée.",
  ratWriteHint:
    "À l'envoi, ceci est épinglé sur vos fournisseurs IPFS et ancré (URI + hash blake2b-256) sur votre réponse. Informatif uniquement ; n'affecte jamais la validation ni les décomptes.",

  // --- Submit bar ----------------------------------------------------------
  switchNetwork: "Basculez votre portefeuille sur {network} pour envoyer",

  // --- Submitted panel -----------------------------------------------------
  submittedTitle: "Réponse envoyée",
  submittedText:
    "Votre réponse a été publiée sous le label de métadonnées 17. Elle peut mettre quelques instants à apparaître dans le décompte, le temps que l'indexeur se mette à jour.",
  viewResults: "Voir les résultats",

  // --- Empty / loading / error --------------------------------------------
  loading: "Chargement…",
  notFound: "Sondage introuvable.",
  withheld:
    "Ce sondage n'est pas affiché sur ce site : il a été signalé et jugé illicite. Il reste sur la blockchain Cardano.",
  loadError:
    "Impossible de charger depuis le réseau. Il peut s'agir d'une erreur transitoire.",
  retry: "Réessayer",
};

export default respond;
