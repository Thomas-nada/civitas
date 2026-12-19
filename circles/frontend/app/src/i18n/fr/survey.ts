/**
 * French survey catalog. Units localized (bytes → octets where relevant);
 * number grouping is handled by `n()` via Intl. Placeholders match English.
 */
import type { Messages } from "../en/survey";

const survey: Messages = {
  // Top navigation
  backAll: "Tous les sondages",

  // Question type labels (BASE_TYPE)
  typeCustom: "Personnalisé",
  typeSingleChoice: "Choix unique",
  typeMultiSelect: "Choix multiple",
  typeRanking: "Classement",
  typeNumericRange: "Plage numérique",
  typePointsAllocation: "Points",
  typeRating: "Notation",

  // Unverified cancellation notice
  claimedNoticeStrong: "Annulation revendiquée non vérifiée.",
  claimedNoticeRest:
    "Une annulation référençant ce sondage a été publiée, mais ce client n'a pas pu vérifier qu'elle provenait du propriétaire du sondage ; elle n'est donc pas prise en compte. Seule une annulation signée par le propriétaire invalide un sondage.",

  // Sondage clos sans résultat final. {hours} : nombre localisé, à la
  // demi-heure, au moins 1.
  settlingNoticeStrong:
    "Le vote est terminé ; le résultat n'est pas encore final.",
  settlingNoticeRest:
    "Les résultats ci-dessous sont provisoires et peuvent encore changer : les derniers blocs de l'époque de fin du sondage pourraient être remplacés. Le résultat final est publié dès que la chaîne l'exclut, dans environ {hours} h.",
  settlingNoticeRestSoon:
    "Les résultats ci-dessous sont provisoires et peuvent encore changer : les derniers blocs de l'époque de fin du sondage pourraient être remplacés. Le résultat final est publié dès que la chaîne l'exclut, dans moins d'une heure.",
  finalizingNoticeStrong: "Le vote est terminé.",
  finalizingNoticeRest:
    "Le résultat final est en préparation. Les résultats ci-dessous sont provisoires jusqu'à sa publication.",

  // Avis de définition invalide (sondage non décomptable)
  invalidNoticeStrong: "Définition invalide.",
  invalidNoticeRest:
    "La définition on-chain de ce sondage n'est pas conforme à CIP-179 v5 (mauvaise version de spec, ou une contrainte interdite par la spec) : elle est donc non décomptable : aucun résultat n'est produit et répondre est désactivé. La définition reste on-chain à titre de référence.",

  // Avis « pas encore sur la chaîne » (sondage optimiste bloqué)
  notOnChainNoticeStrong: "Pas encore sur la chaîne.",
  notOnChainNoticeRest:
    "La transaction publiant ce sondage n'a pas été observée dans un bloc depuis un moment ; elle n'a peut-être pas été acceptée par le réseau. Le sondage n'est visible que dans cette session ; s'il n'atterrit jamais, publiez-le à nouveau.",

  // Respond CTA
  respondCta: "Répondre à ce sondage",

  // Owner controls (cancel)
  cancelSubmittedTitle: "Annulation envoyée",
  cancelSubmittedBody:
    "Les nouvelles réponses seront rejetées une fois l'annulation indexée. La définition reste on-chain à titre de référence.",
  ownerText:
    "Vous pouvez le retirer : les réponses existantes restent on-chain, mais les nouvelles sont rejetées.",
  ownerTextStrong: "Vous êtes le propriétaire de ce sondage.",
  cancelSurvey: "Annuler le sondage",
  cancelling: "Annulation…",
  confirmCancel: "Confirmer l'annulation",
  keep: "Conserver",
  switchNetwork: "Basculez votre portefeuille sur {network} pour annuler",

  // Lier le sondage à une action de gouvernance (entrée vers /survey/:key/link)
  linkTitle: "Lier ce sondage à une action de gouvernance",
  linkHint:
    "Annoncez-le depuis une action de gouvernance Conway : Surveys and Polls produit le document d'ancre CIP-108 lié, et peut construire et soumettre une Info Action qui le porte.",
  linkCta: "Ouvrir l'outil de liaison",
  linkWindowClosed:
    "La fenêtre de liaison est fermée : une action de gouvernance correspondante devait être proposée pendant l'époque {submitEpoch}, et une action proposée maintenant survivrait au sondage.",

  // Header
  untitledSurvey: "Sondage sans titre",
  govLinkBadge: "Action liée",
  govLinkAdvertisedFallback: "Annoncé par une action de gouvernance",
  govLinkAdvertisedBy: "Annoncé par",
  govLinkMeta:
    "le sondage et le vote se clôturent tous deux à l'epoch {epoch} · ouvert à tous les rôles éligibles · voter sur l'action liée est optionnel",
  // Carte de résumé du sondage (en-tête) : métadonnées + décompte par rôle
  // (sans pourcentages inter-rôles — électorats distincts, non comparables).
  summaryQuestions: "Questions",
  summaryEligible: "Éligibles",
  summaryEnds: "Clôture",
  summaryResponses: "Réponses",

  // Per-question result widgets
  qLabel: "Q{n}",
  noPrompt: "(sans intitulé)",
  abstained: "{n} abstention(s)",
  typeSuffixResponders: "% des répondants",
  typeSuffixFirstPreferences: "premières préférences",
  typeSuffixDistribution: "distribution",
  typeSuffixAverageAllocation: "allocation moyenne",
  typeSuffixNumericGrid: "grille numérique",
  typeSuffixLabelledScale: "échelle libellée",
  typeSuffixInterpretedOffchain: "interprété off-chain",
  typeLabelJoined: "{base} · {suffix}",
  pointsMeta: "{avg} pts",

  // Histogram card
  histMean: "moyenne",
  histMedian: "médiane",

  // Custom card
  customCountLabel: "réponses libres · comptabilisées selon le schéma externe",

  // Détail supplémentaire — recalculé localement, hors empreinte du décompte
  derived: "calculé localement",
  derivedTitle:
    "Relu depuis les réponses comptabilisées, dans votre navigateur. Contrairement aux chiffres ci-dessus, cela ne fait pas partie de ce que l'empreinte de l'artefact de décompte engage.",

  // Empty states
  noResponsesYet: "Aucune réponse pour l'instant.",

  // Exclusion meta
  exclBeforeSurveyLabel: "Soumise avant le sondage",
  exclBeforeSurveyHint: "enregistrée dans un bloc antérieur à celui du sondage",
  exclAfterDeadlineLabel: "Soumise après la date limite",
  exclAfterDeadlineHint: "enregistrée après end_epoch {epoch}",
  exclInvalidLabel: "Invalide pour ce sondage",
  exclInvalidHint:
    "réponse hors contrainte, rôle inéligible ou réponse requise manquante",
  exclUnprovenLabel: "Preuve d'identifiant en échec",
  exclUnprovenHint:
    "la transaction de réponse ne prouve pas l'identifiant du rôle revendiqué",
  exclSupersededLabel: "Remplacée par une réponse ultérieure",
  exclSupersededHint: "même rôle + identifiant · la plus récente l'emporte",
  exclUndecryptableLabel: "Impossible à déchiffrer ou à décoder",
  exclUndecryptableHint: "charge utile malformée ou non conforme",

  // Exclusion panel
  exclHeadTitle: "Pourquoi des réponses n'ont pas été comptées",
  exclHeadNote: "vérifications on-chain uniquement",
  exclHeadNoteProofs:
    "vérifications on-chain + verdicts de preuve de l'indexeur",
  exclFootnote1:
    "Les réponses exclues restent on-chain mais ne sont pas comptabilisées. Les vérifications d'éligibilité qui nécessitent l'état du registre (appartenance à un rôle revérifiée au snapshot",
  exclFootnote2:
    "et preuves d'identifiant) sont résolues par un indexeur et ne sont pas reflétées ici.",
  exclFootnoteProofs1:
    "Les réponses exclues restent on-chain mais ne sont pas comptabilisées. Les preuves d'identifiant affichées ici sont les verdicts de l'indexeur ; l'appartenance à un rôle et les poids de vote revérifiés au snapshot",
  exclFootnoteProofs2:
    "sont résolus à la finalisation et ne sont pas reflétés ici.",

  // Individual responses
  circlesTitle: "Cercles",
  circlesHint:
    "Un cercle par réponse. Chaque segment est la part d'une option dans le total de cette réponse ; un cercle plus grand signifie un total plus élevé. Un anneau uni est un total donné sans répartition.",
  circlesExternalTitle: "Récupéré depuis",
  circlesExternalHint:
    "Recueillis par ce site à partir de publications sur X, et repris ici tels qu'il les publie. Ce ne sont pas des réponses à ce sondage. Une catégorie absente de ce sondage est dessinée en gris ; un anneau vide est une publication sans chiffres.",
  circleExternalPost: "Publication source",
  circleExternalNoNumbers: "Pas encore de chiffres",
  circleDetailTitle: "Cercle NCL",
  circleDetailBack: "Tous les cercles",
  circleDetailMissing: "Ce cercle est introuvable.",
  circleDetailDraw: "Dessinez le vôtre",
  circleRationale: "Justification",
  circleRationaleUnread:
    "La justification est illisible ou ne correspond pas à son hash.",
  circleRationaleOpen: "Ouvrir le document",
  combinedTitle: "Tous les cercles réunis",
  combinedHint:
    "Les réponses à ce sondage et les cercles récupérés sur d'autres sites, moyennés ensemble à raison d'une voix par cercle. Une personne présente sur plusieurs sites compte une fois pour chacun. La proposition de référence d'Intersect est exclue.",
  combinedSurveyTitle: "Réponses au sondage CIP-179 réunies",
  combinedSurveyHint:
    "Uniquement les réponses à ce sondage, en moyenne, avec une voix par réponse.",
  combinedDrepTitle: "Moyenne pondérée des DReps",
  combinedDrepHint:
    "Seulement les cercles des DReps actifs, chacun compté selon les ada qui lui sont délégués : un DRep plus grand pèse davantage sur la moyenne. Un DRep compte une fois : avec la réponse qu'il a signée ici, sinon avec son dernier cercle sur un autre site. Ce sont les autres sites qui indiquent quels auteurs sont des DReps ; Civitas ne le vérifie pas.",
  combinedDrepVoices: "DReps comptés",
  combinedPower: "Pouvoir de vote compté",
  combinedMean: "Total moyen",
  combinedMedian: "Total médian",
  combinedVoices: "Cercles comptés",
  combinedSplit:
    "Montant moyen par catégorie. L'argent qu'un cercle donne à une catégorie qui lui est propre, ou ne répartit pas, apparaît sous Autre.",
  combinedOther: "Autre",
  circleLimits: "Chaque catégorie accepte de {min} à {max} ada.",
  circleLimitsOutside:
    "Chaque catégorie accepte de {min} à {max} ada. Hors limites : {options}. La réponse ne peut pas être soumise tant qu'elles ne sont pas modifiées.",
  focusTallyTitle: "Sondage NCL CIP-179 : réponses aux options 1 et 2",
  combinedHeading: "Résultats agrégés",
  circlesOthersTitle: "Autres cercles que nous prenons en compte",
  circleUnit: "millions d'ada",
  circleOptionChip: "Option {n}",
  circleTrackCategoriesNote: "Vous préférez ne pas utiliser de catégories ?",
  circleTrackToTotal: "Indiquer seulement un total",
  circleTrackTotalNote:
    "Vous indiquez un total sans catégories. Des montants par catégorie sont la réponse préférée.",
  circleTrackToCategories: "Répondre avec des catégories",
  tabsLabel: "Sections",
  tabResults: "Résultats",
  tabSurvey: "Sondage",
  tabCircles: "Cercles",
  tabGuide: "Guide",
  tabMethod: "Notre calcul",
  combinedHow: "Comment ces chiffres sont calculés",
  methodTitle: "Comment les deux cercles sont calculés",
  methodWhy:
    "Intersect a annoncé qu'elle réviserait la limite de variation nette 2027 à partir de ce que publient la communauté et les DReps, en faisant la moyenne des répartitions pondérée par le pouvoir de vote des DReps. La page des résultats montre donc deux cercles : ce qu'ont demandé tous ceux qui ont publié un cercle, et ce qu'ont demandé les DReps lorsque chacun compte selon les ada qui lui sont délégués. Civitas est un outil communautaire, pas celui d'Intersect : ces chiffres sont sa propre lecture de données publiques, pas le calcul d'Intersect.",
  methodPost: "La publication d'Intersect sur la révision de la limite",
  methodAllTitle: "Tous les cercles réunis",
  methodAll1:
    "Chaque cercle qui a un total compte une fois : chaque réponse au sondage sur la chaîne et chaque cercle recueilli sur les autres sites. Le cercle de 520M d'Intersect est la proposition à laquelle les autres répondent ; il est donc laissé de côté.",
  methodAll2:
    "Le total moyen est la somme des totaux divisée par le nombre de cercles. Le total médian est celui du milieu : la moitié a demandé plus, la moitié moins.",
  methodAll3:
    "Une personne présente sur plusieurs sites compte une fois par site. Le cercle montre le montant moyen par catégorie. L'argent qu'un cercle donne à une catégorie qui lui est propre, ou ne répartit pas, est dessiné sous Autre : le cercle donne ainsi le total moyen.",
  methodDrepTitle: "Moyenne pondérée des DReps",
  methodDrep1:
    "Seuls les DReps actifs comptent. Chacun compte selon son pouvoir de vote : les ada qui lui sont délégués, lus sur la chaîne via Koios.",
  methodDrep2:
    "Un DRep compte une fois. S'il a répondu au sondage sur la chaîne, c'est cette réponse qui est retenue, car elle est signée avec sa clé de DRep. Sinon, c'est son dernier cercle sur un autre site.",
  methodDrep3:
    "Le total moyen est le total de chaque DRep multiplié par son pouvoir de vote, le tout additionné puis divisé par l'ensemble du pouvoir de vote compté. Le montant de chaque catégorie est calculé de la même façon : le cercle donne ainsi le total moyen.",
  methodDrep4:
    "Le total médian est le total auquel la moitié du pouvoir de vote compté est dépassée.",
  methodSourcesTitle: "Sources",
  methodSourceSurveyName: "Le sondage sur la chaîne",
  methodSourceSurvey:
    "des réponses enregistrées sur Cardano, chacune signée avec la clé de DRep du répondant.",
  methodSourceCopied:
    "des cercles que son responsable recopie de publications sur X, avec le DRep de chaque auteur lorsqu'il est connu.",
  methodSourceForum:
    "des cercles dessinés sur le site ou recopiés de publications sur X. Le site indique les DReps qu'il a vérifiés ; Civitas compte aussi les non vérifiés.",
  methodSourcesFresh:
    "Les autres sites sont relus toutes les dix minutes, et le pouvoir de vote aussi souvent. Intersect ne possède ni n'exploite aucun de ces outils.",
  methodNotesTitle: "Bon à savoir",
  methodNote4:
    "D'autres outils peuvent afficher des chiffres différents à partir des mêmes cercles. Chacun lit ses propres sites, décide lui-même quels auteurs sont des DReps et lequel des cercles d'un DRep retenir, lit le pouvoir de vote à son propre moment, et peut classer l'argent dans d'autres catégories. Civitas compte les DReps que l'une de ses sources désigne ; il en compte donc en général plus qu'un site seul.",
  methodNote1:
    "Les auteurs qui sont des DReps sont ceux que les autres sites indiquent. Civitas ne le vérifie pas. Seule une réponse au sondage sur la chaîne prouve qu'elle vient du DRep.",
  methodNote2:
    "Quelques grands DReps détiennent l'essentiel du pouvoir de vote compté : un nouveau cercle d'un grand DRep peut déplacer la moyenne pondérée de dizaines de millions.",
  methodNote3:
    "Les DReps comptés détiennent une petite part de tout le pouvoir de vote délégué. La plupart des DReps n'ont pas publié de cercle.",
  guideTitle: "Comment répondre",
  guideIntro:
    "Ce sondage s'adresse aux DReps. Choisissez la façon qui correspond à la manière dont vous détenez votre clé DRep.",
  guideWalletTitle: "Avec un portefeuille de navigateur",
  guideWallet1:
    "Cliquez sur Connecter un portefeuille en haut et choisissez celui qui détient votre clé DRep.",
  guideWallet2: "Cliquez sur Répondre à ce sondage.",
  guideAnswer:
    "Saisissez un montant en millions d'ada pour chaque catégorie (0 écarte une catégorie), et ajoutez une justification si vous le souhaitez.",
  guideWallet4:
    "Cliquez sur Signer et soumettre, puis approuvez la transaction dans votre portefeuille.",
  guideCliTitle: "Avec des clés en ligne de commande",
  guideCli1:
    "Cliquez sur Répondre à ce sondage, ignorez Connecter un portefeuille et saisissez votre identifiant DRep dans le cadre en dessous.",
  guideScriptTitle: "En tant que DRep à script",
  guideCli3:
    "Cliquez sur Créer le fichier pour cardano-cli et téléchargez response.json. Conservez le fichier tel quel. La page affiche aussi ces commandes avec le hachage de votre clé DRep déjà rempli.",
  guideCliNeeds:
    "Il vous faut : cardano-cli avec un accès au réseau, une adresse de paiement avec quelques ada et sa clé de signature (payment.skey), et votre clé de signature DRep (drep.skey). La réponse ne paie personne ; le seul coût est celui des frais de transaction.",
  guideUtxo:
    "Trouvez une sortie à votre adresse de paiement pour payer les frais et notez-la comme <TX_IN>, sous la forme txhash#index.",
  guideCliBuild:
    "Construisez la transaction. <DREP_KEY_HASH> est le hachage de votre clé DRep ; la page le remplit à partir de votre identifiant DRep. C'est son inscription comme signataire requis qui prouve que la réponse est la vôtre.",
  guideCliSign: "Signez avec votre clé de paiement et votre clé DRep.",
  guideSubmit: "Soumettez.",
  guideCheck:
    "Vérification : cette commande affiche l'identifiant de la transaction. Dans un explorateur, la transaction présente des métadonnées sous l'étiquette 17.",
  guideScriptNeeds:
    "Pour un DRep qui est un script natif (multi-signature). Il vous faut : cardano-cli avec un accès au réseau, une adresse de paiement avec quelques ada et sa clé de signature (payment.skey), le fichier du script de votre DRep enregistré sous drep.script, et les clés de signature que le script exige.",
  guideScriptAddress:
    "Calculez l'adresse du script. cardano-cli n'attache un script que si la transaction l'utilise ; la réponse dépense donc une petite sortie détenue à cette adresse.",
  guideScriptFund:
    "Envoyez 2 ada à cette adresse, une seule fois. Ils vous reviennent en monnaie dans la réponse.",
  guideScriptUtxo:
    "Une fois la transaction confirmée, trouvez la nouvelle sortie et notez-la comme <SCRIPT_TX_IN>. Choisissez un nouveau <TX_IN> à votre adresse de paiement pour les frais.",
  guideScriptBuild:
    "Construisez la réponse. Répétez --required-signer-hash pour chaque clé qui signera pour le script, en nombre suffisant pour le satisfaire. <SIGNATURES> est ce nombre de clés plus une pour la clé de paiement.",
  guideScriptSign:
    "Signez avec la clé de paiement et chacune de ces clés (un --signing-key-file par signataire).",
  guideScriptWitness:
    "Si les signataires sont sur des machines distinctes : chacun crée un témoin à partir du même response.tx.raw, puis une personne les assemble.",
  guideScriptTimelock:
    "Un script avec verrous temporels exige aussi des --invalid-before et --invalid-hereafter correspondants dans la commande de construction.",
  guideScriptPlutus:
    "Un DRep qui est un script Plutus ne peut pas répondre à ce sondage.",
  guideAfter:
    "Seules les réponses inscrites sur la chaîne comptent. La vôtre apparaît ici quelques minutes après la confirmation de la transaction, et une nouvelle réponse la remplace.",
  circleMine: "Mon cercle",
  circleMineEmpty: "Saisissez vos montants pour tracer votre cercle.",
  circleTotalOnly: "Un total sans répartition.",
  circleAmount: "{n} M",
  circleCaption: "ADA NCL",
  circleColOption: "Domaine",
  circleColAmount: "ADA",
  circleColShare: "Part",
  circlePost: "Mon cercle NCL",
  circleShare: "Partager",
  circleShareMine: "Partager mon cercle",
  individualResponses: "Réponses individuelles",
  showMore: "Afficher {n} de plus ({left} restantes)",

  // Response card
  responseRationaleTitle:
    "Ouvrir le document de justification du votant dans un nouvel onglet (non vérifié par hash)",
  responseRationale: "justification",
  responseSealed: "(scellée, pas encore révélée)",

  // Results body — counted/excluded/export
  counted: "{n} comptée(s)",
  pendingProofs: "{n} en attente de vérification de preuve",
  excluded: "{n} exclue(s)",
  exportCsv: "Exporter en CSV",
  incomplete:
    "Il existe on-chain plus de transactions label 17 que ce qui a pu être chargé, ce décompte peut donc omettre des réponses.",

  // Note informative (affichée sur chaque vue de résultats). Les décomptes de
  // Tessera sont indicatifs ; le créateur du sondage interprète le résultat.
  // Résultats finaux (vue artefact) : sélecteur de pondération + exports
  weightingLabel: "Pondération",
  weightingChain: "Pondéré par la chaîne",
  weightingOne: "Une voix chacun",
  exportArtifact: "Exporter l'artefact",
  exportVotesCsv: "Exporter les votes (CSV)",
  weightedShowRaw: "Voir les réponses brutes",
  weightedShowFinal: "Résultats finaux",
  weightedCounted: "{n} comptées",
  weightedVotingWeight: "{ada} ₳ de poids de vote",
  weightedTurnout: "{pct} % de participation",
  weightedBarMeta: "{ada} ₳ · {n}",
  weightedCancelledTitle: "Sondage annulé par son propriétaire",
  weightedCancelledBody:
    "Une annulation prouvée par le propriétaire a été enregistrée sur la chaîne à l'époque {epoch} ; aucun résultat n'est décompté.",
  weightedFootnote:
    "appartenance & pondérations lues à la fin de l'époque {epoch} depuis {provider} · re-vérifiable indépendamment · artefact {hash}",

  // Role filter
  roleFilterLabel: "Décompte par rôle",

  // Sealed results states
  sealedCancelledTitle: "Ce sondage a été annulé",
  sealedCancelledBody:
    "Le propriétaire l'a retiré. Les éventuelles réponses scellées restent on-chain mais ne sont pas comptabilisées.",
  sealedUnsupportedTitle: "Chaîne drand non prise en charge",
  sealedUnsupportedBody:
    "Ce sondage scellé épingle une chaîne drand que Surveys and Polls ne peut pas déchiffrer ; seule quicknet est prise en charge ici.",
  sealedTitle: "Les réponses sont scellées",
  sealedBody:
    "{n} {responses} chiffrée(s) collectée(s). Elles s'ouvriront {date}. Personne, pas même le propriétaire, ne peut les lire avant la publication du round drand.",
  responseSingular: "réponse",
  responsePlural: "réponses",
  revealingTitle: "Révélation…",
  revealingBody:
    "Récupération de la balise drand et déchiffrement des réponses.",
  revealErrorTitle: "Échec de la révélation",
  sealedRevealableTitle: "Les réponses peuvent maintenant être révélées",
  sealedRevealableBody:
    "Le round drand a été publié le {date}. La révélation déchiffre les {n} {responses} scellée(s) dans votre navigateur et les comptabilise.",
  revealAll: "Révéler toutes les réponses",

  // Labels-unavailable notice
  labelsTitle: "Libellés de présentation indisponibles",
  labelsBody1: "Le document off-chain (",
  labelsBody2:
    ") n'a pas pu être récupéré ou a échoué à sa vérification de hash, les titres et les libellés d'options ne peuvent donc pas être affichés.",
  labelsBodyAccurate: "Les résultats restent exacts",
  labelsBody3:
    " : chaque type de question, décompte et contrainte est on-chain, et les réponses référencent les",
  labelsBodyIndices: "indices",
  labelsBody4: " des options, qui sont comptabilisés normalement.",

  // Empty / loading / error
  loading: "Chargement…",
  notFound: "Sondage introuvable.",
  withheld:
    "Ce sondage n'est pas affiché sur ce site : il a été signalé et jugé illicite. Il reste sur la blockchain Cardano.",
  loadError:
    "Échec du chargement depuis le réseau. Il peut s'agir d'une erreur transitoire.",
  retry: "Réessayer",

  // Signalement, et ce que ce site masque
  reportResponse: "Signaler",
  reportResponseTitle: "Signaler cette réponse",
  hiddenResponsesOne:
    "Une réponse est masquée sur ce site : elle a été signalée et jugée illicite. Le résultat final la compte toujours.",
  hiddenResponsesMany:
    "{n} réponses sont masquées sur ce site : elles ont été signalées et jugées illicites. Le résultat final les compte toujours.",
};

export default survey;
