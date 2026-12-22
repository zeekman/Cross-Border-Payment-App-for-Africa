import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from './locales/en/translation.json';
import sw from './locales/sw/translation.json';
import fr from './locales/fr/translation.json';
import ha from './locales/ha/translation.json';
import yo from './locales/yo/translation.json';
import pt from './locales/pt/translation.json';
import am from './locales/am/translation.json';

export const SUPPORTED_LANGUAGES = ['en', 'sw', 'fr', 'ha', 'yo', 'pt', 'am'];

export function detectBrowserLanguage() {
  if (typeof navigator === 'undefined') return null;
  const langs = navigator.languages?.length ? navigator.languages : [navigator.language];
  for (const l of langs) {
    const base = String(l || '').toLowerCase().split('-')[0];
    if (SUPPORTED_LANGUAGES.includes(base)) return base;
  }
  return null;
}

const savedLanguage = typeof window !== 'undefined' ? localStorage.getItem('afripay_lang') : null;
const initialLanguage = savedLanguage || detectBrowserLanguage() || 'en';

const RTL_LOCALES = ['ar'];

/**
 * Ethiopic (Ge'ez) script font loading (#1697).
 *
 * Noto Sans Ethiopic is self-hosted (no third-party CDN) and subset to the
 * Ethiopic Unicode ranges. The stylesheet is only injected when the active
 * language is Amharic so other users never download the font.
 */
const ETHIOPIC_FONT_LANGUAGE = 'am';
const ETHIOPIC_FONT_STYLESHEET_ID = 'ethiopic-font-stylesheet';
const ETHIOPIC_FONT_STYLESHEET_HREF = '/fonts/noto-sans-ethiopic.css';
const ETHIOPIC_FONT_FILES = [
  '/fonts/noto-sans-ethiopic-400.woff2',
  '/fonts/noto-sans-ethiopic-700.woff2',
];

function loadEthiopicFont() {
  if (typeof document === 'undefined') return;
  if (document.getElementById(ETHIOPIC_FONT_STYLESHEET_ID)) return;
  const link = document.createElement('link');
  link.id = ETHIOPIC_FONT_STYLESHEET_ID;
  link.rel = 'stylesheet';
  link.href = ETHIOPIC_FONT_STYLESHEET_HREF;
  link.setAttribute('data-ethiopic-font', 'true');
  document.head.appendChild(link);
}

function unloadEthiopicFont() {
  if (typeof document === 'undefined') return;
  const link = document.getElementById(ETHIOPIC_FONT_STYLESHEET_ID);
  if (link && link.parentNode) {
    link.parentNode.removeChild(link);
  }
}

function notifyServiceWorkerAboutFont(language) {
  if (typeof navigator === 'undefined' || !navigator.serviceWorker) return;
  const message = {
    type: 'ETHIOPIC_FONT_PRECACHE',
    language,
    enabled: language === ETHIOPIC_FONT_LANGUAGE,
    files: ETHIOPIC_FONT_FILES,
    stylesheet: ETHIOPIC_FONT_STYLESHEET_HREF,
  };
  const send = () => {
    navigator.serviceWorker.ready
      .then((registration) => {
        const target = registration.active || registration.waiting || registration.installing;
        if (target) target.postMessage(message);
      })
      .catch(() => {
        /* service worker unavailable — font still loads from the network */
      });
  };
  if (navigator.serviceWorker.controller) {
    send();
  } else {
    navigator.serviceWorker.addEventListener('controllerchange', send, { once: true });
  }
}

function applyLanguageSideEffects(language) {
  if (typeof document !== 'undefined') {
    document.documentElement.lang = language;
    document.documentElement.dir = RTL_LOCALES.includes(language) ? 'rtl' : 'ltr';
  }
  if (language === ETHIOPIC_FONT_LANGUAGE) {
    loadEthiopicFont();
  } else {
    unloadEthiopicFont();
  }
  notifyServiceWorkerAboutFont(language);
}

/**
 * Translations for the disputes list/detail pages (#1694) and the loyalty
 * rewards page (#1695). Kept here so they are available in every supported
 * locale even when the JSON bundles have not been regenerated yet.
 */
const featureTranslations = {
  en: {
    disputes: {
      title: 'Disputes',
      subtitle: 'Track disputes you have opened or that involve your payments.',
      empty: 'No disputes found',
      emptyHint: 'Disputes you open from a payment will appear here.',
      loading: 'Loading disputes…',
      loadError: 'Could not load disputes. Please try again.',
      retry: 'Retry',
      filters: {
        all: 'All',
        status: 'Status',
        searchPlaceholder: 'Search by dispute ID or payment',
      },
      status: {
        open: 'Open',
        awaiting_resolution: 'Awaiting resolution',
        appeal_window: 'Appeal window',
        under_appeal: 'Under appeal',
        resolved: 'Resolved',
        expired: 'Expired',
      },
      timeline: {
        title: 'Timeline',
        opened: 'Dispute opened',
        evidence: 'Evidence submitted',
        voting: 'Voting in progress',
        resolved: 'Dispute resolved',
        appeal_window: 'Appeal window opened',
        appealed: 'Dispute appealed',
        final: 'Decision final',
        claim_expired: 'Claim expired',
      },
      parties: {
        title: 'Parties',
        sender: 'Sender',
        recipient: 'Recipient',
        agent: 'Agent',
        copy: 'Copy address',
        copied: 'Address copied',
      },
      evidence: {
        title: 'Evidence',
        empty: 'No evidence submitted yet.',
        submittedBy: 'Submitted by {{party}}',
        submittedAt: 'Submitted {{date}}',
        integrity: {
          label: 'Integrity',
          verified: 'Verified',
          pending: 'Pending verification',
          failed: 'Verification failed',
        },
        download: 'Download',
        add: 'Add evidence',
        upload: 'Upload evidence',
        uploading: 'Uploading… {{percent}}%',
        uploadSuccess: 'Evidence uploaded successfully.',
        uploadError: 'Evidence upload failed. Please try again.',
        fileTooLarge: 'File is too large. Maximum size is {{size}}.',
        tooManyFiles: 'Evidence limit reached. You can submit up to {{count}} items.',
        deadlinePassed: 'The evidence deadline has passed.',
        limitReached: 'You have reached the evidence limit for this dispute.',
        remaining: '{{count}} evidence submissions remaining',
        chooseFile: 'Choose file',
      },
      appeal: {
        action: 'Appeal',
        title: 'Appeal this dispute',
        description: 'You can appeal the decision while the appeal window is open.',
        confirm: 'Submit appeal',
        reason: 'Reason for appeal',
        reasonPlaceholder: 'Explain why you are appealing…',
        success: 'Appeal submitted.',
        error: 'Could not submit appeal. Please try again.',
        unavailable: 'Appeals are not available at this stage.',
        windowClosed: 'The appeal window has closed.',
      },
      claim: {
        action: 'Claim',
        title: 'Claim funds',
        description: 'The claim deadline has expired. You can now claim the remaining funds.',
        confirm: 'Claim funds',
        success: 'Funds claimed successfully.',
        error: 'Could not claim funds. Please try again.',
      },
      outcome: {
        title: 'Outcome',
        resolvedInFavourOf: 'Resolved in favour of {{party}}',
        fundsMoved: 'Funds moved',
        amount: 'Amount',
        transaction: 'View on Stellar Explorer',
        noOutcome: 'No outcome recorded yet.',
      },
      countdown: {
        label: 'Time remaining',
        expired: 'Expired',
        days: '{{count}}d',
        hours: '{{count}}h',
        minutes: '{{count}}m',
        seconds: '{{count}}s',
      },
      backToList: 'Back to disputes',
      notFound: 'Dispute not found.',
    },
    rewards: {
      title: 'Rewards',
      subtitle: 'Redeem your loyalty points for rewards.',
      balance: {
        label: 'Available balance',
        points: '{{count}} points',
      },
      tiers: {
        title: 'Reward tiers',
        empty: 'No reward tiers available yet.',
        cost: '{{count}} points',
        reward: 'Reward',
        redeem: 'Redeem',
        nextTier: 'Next tier',
        progress: '{{current}} / {{target}} points',
        maxTier: 'You have reached the highest tier.',
        progressLabel: 'Progress to next tier',
      },
      history: {
        title: 'Redemption history',
        empty: 'No redemptions yet.',
        redeemed: 'Redeemed {{reward}}',
        date: 'Date',
        status: 'Status',
        statuses: {
          pending: 'Pending',
          completed: 'Completed',
          failed: 'Failed',
        },
      },
      redeem: {
        title: 'Redeem reward',
        description: 'Redeem {{reward}} for {{cost}} points?',
        confirm: 'Confirm redemption',
        cancel: 'Cancel',
        pinLabel: 'Enter your PIN to confirm',
        pinPlaceholder: 'PIN',
        submitting: 'Redeeming…',
        success: 'Reward redeemed successfully.',
        error: 'Redemption failed. Please try again.',
        insufficientBalance: 'You do not have enough points for this reward.',
        invalidPin: 'Incorrect PIN. Please try again.',
        kycRequired: 'Verify identity to redeem',
        kycDescription: 'Identity verification is required before you can redeem rewards.',
        kycCta: 'Verify identity to redeem',
      },
      loadError: 'Could not load rewards. Please try again.',
      retry: 'Retry',
    },
  },
  sw: {
    disputes: {
      title: 'Migogoro',
      subtitle: 'Fuatilia migogoro uliyoifungua au inayohusisha malipo yako.',
      empty: 'Hakuna migogoro iliyopatikana',
      emptyHint: 'Migogoro unayoifungua kutoka kwenye malipo itaonekana hapa.',
      loading: 'Inapakia migogoro…',
      loadError: 'Imeshindwa kupakia migogoro. Tafadhali jaribu tena.',
      retry: 'Jaribu tena',
      filters: {
        all: 'Zote',
        status: 'Hali',
        searchPlaceholder: 'Tafuta kwa kitambulisho cha mgogoro au malipo',
      },
      status: {
        open: 'Wazi',
        awaiting_resolution: 'Inasubiri uamuzi',
        appeal_window: 'Muda wa rufaa',
        under_appeal: 'Chini ya rufaa',
        resolved: 'Imetatuliwa',
        expired: 'Imeisha muda',
      },
      timeline: {
        title: 'Mfuatano wa matukio',
        opened: 'Mgogoro umefunguliwa',
        evidence: 'Ushahidi umewasilishwa',
        voting: 'Upigaji kura unaendelea',
        resolved: 'Mgogoro umetatuliwa',
        appeal_window: 'Muda wa rufaa umefunguliwa',
        appealed: 'Mgogoro umerufaniwa',
        final: 'Uamuzi ni wa mwisho',
        claim_expired: 'Muda wa kudai umeisha',
      },
      parties: {
        title: 'Wahusika',
        sender: 'Mtumaji',
        recipient: 'Mpokeaji',
        agent: 'Wakala',
        copy: 'Nakili anwani',
        copied: 'Anwani imenakiliwa',
      },
      evidence: {
        title: 'Ushahidi',
        empty: 'Hakuna ushahidi uliowasilishwa bado.',
        submittedBy: 'Umewasilishwa na {{party}}',
        submittedAt: 'Umewasilishwa {{date}}',
        integrity: {
          label: 'Uadilifu',
          verified: 'Umethibitishwa',
          pending: 'Unasubiri uthibitisho',
          failed: 'Uthibitisho umeshindikana',
        },
        download: 'Pakua',
        add: 'Ongeza ushahidi',
        upload: 'Pakia ushahidi',
        uploading: 'Inapakia… {{percent}}%',
        uploadSuccess: 'Ushahidi umepakiwa kwa mafanikio.',
        uploadError: 'Kupakia ushahidi kumeshindikana. Tafadhali jaribu tena.',
        fileTooLarge: 'Faili ni kubwa mno. Ukubwa wa juu ni {{size}}.',
        tooManyFiles: 'Kikomo cha ushahidi kimefikiwa. Unaweza kuwasilisha hadi {{count}} vipengele.',
        deadlinePassed: 'Muda wa mwisho wa ushahidi umepita.',
        limitReached: 'Umefikia kikomo cha ushahidi kwa mgogoro huu.',
        remaining: 'Zimebaki {{count}} nafasi za kuwasilisha ushahidi',
        chooseFile: 'Chagua faili',
      },
      appeal: {
        action: 'Rufaa',
        title: 'Rufani mgogoro huu',
        description: 'Unaweza kufanya rufaa wakati muda wa rufaa ukiwa wazi.',
        confirm: 'Wasilisha rufaa',
        reason: 'Sababu ya rufaa',
        reasonPlaceholder: 'Eleza kwa nini unafanya rufaa…',
        success: 'Rufaa imewasilishwa.',
        error: 'Imeshindwa kuwasilisha rufaa. Tafadhali jaribu tena.',
        unavailable: 'Rufaa hazipatikani katika hatua hii.',
        windowClosed: 'Muda wa rufaa umefungwa.',
      },
      claim: {
        action: 'Dai',
        title: 'Dai fedha',
        description: 'Muda wa kudai umeisha. Sasa unaweza kudai fedha zilizobaki.',
        confirm: 'Dai fedha',
        success: 'Fedha zimedaiwa kwa mafanikio.',
        error: 'Imeshindwa kudai fedha. Tafadhali jaribu tena.',
      },
      outcome: {
        title: 'Matokeo',
        resolvedInFavourOf: 'Imetatuliwa kwa faida ya {{party}}',
        fundsMoved: 'Fedha zimehamishwa',
        amount: 'Kiasi',
        transaction: 'Tazama kwenye Stellar Explorer',
        noOutcome: 'Hakuna matokeo yaliyorekodiwa bado.',
      },
      countdown: {
        label: 'Muda uliobaki',
        expired: 'Imeisha muda',
        days: '{{count}}s',
        hours: '{{count}}sa',
        minutes: '{{count}}dk',
        seconds: '{{count}}sk',
      },
      backToList: 'Rudi kwenye migogoro',
      notFound: 'Mgogoro haukupatikana.',
    },
    rewards: {
      title: 'Zawadi',
      subtitle: 'Badilisha pointi zako za uaminifu kwa zawadi.',
      balance: {
        label: 'Salio linalopatikana',
        points: 'Pointi {{count}}',
      },
      tiers: {
        title: 'Ngazi za zawadi',
        empty: 'Hakuna ngazi za zawadi bado.',
        cost: 'Pointi {{count}}',
        reward: 'Zawadi',
        redeem: 'Badilisha',
        nextTier: 'Ngazi inayofuata',
        progress: 'Pointi {{current}} / {{target}}',
        maxTier: 'Umefikia ngazi ya juu zaidi.',
        progressLabel: 'Maendeleo kuelekea ngazi inayofuata',
      },
      history: {
        title: 'Historia ya ubadilishaji',
        empty: 'Hakuna ubadilishaji bado.',
        redeemed: 'Umebadilisha {{reward}}',
        date: 'Tarehe',
        status: 'Hali',
        statuses: {
          pending: 'Inasubiri',
          completed: 'Imekamilika',
          failed: 'Imeshindikana',
        },
      },
      redeem: {
        title: 'Badilisha zawadi',
        description: 'Badilisha {{reward}} kwa pointi {{cost}}?',
        confirm: 'Thibitisha ubadilishaji',
        cancel: 'Ghairi',
        pinLabel: 'Weka PIN yako kuthibitisha',
        pinPlaceholder: 'PIN',
        submitting: 'Inabadilisha…',
        success: 'Zawadi imebadilishwa kwa mafanikio.',
        error: 'Ubadilishaji umeshindikana. Tafadhali jaribu tena.',
        insufficientBalance: 'Huna pointi za kutosha kwa zawadi hii.',
        invalidPin: 'PIN si sahihi. Tafadhali jaribu tena.',
        kycRequired: 'Thibitisha utambulisho ili kubadilisha',
        kycDescription: 'Uthibitisho wa utambulisho unahitajika kabla ya kubadilisha zawadi.',
        kycCta: 'Thibitisha utambulisho ili kubadilisha',
      },
      loadError: 'Imeshindwa kupakia zawadi. Tafadhali jaribu tena.',
      retry: 'Jaribu tena',
    },
  },
  fr: {
    disputes: {
      title: 'Litiges',
      subtitle: 'Suivez les litiges que vous avez ouverts ou qui concernent vos paiements.',
      empty: 'Aucun litige trouvé',
      emptyHint: 'Les litiges ouverts depuis un paiement apparaîtront ici.',
      loading: 'Chargement des litiges…',
      loadError: 'Impossible de charger les litiges. Veuillez réessayer.',
      retry: 'Réessayer',
      filters: {
        all: 'Tous',
        status: 'Statut',
        searchPlaceholder: 'Rechercher par ID de litige ou paiement',
      },
      status: {
        open: 'Ouvert',
        awaiting_resolution: 'En attente de résolution',
        appeal_window: 'Délai d’appel',
        under_appeal: 'En appel',
        resolved: 'Résolu',
        expired: 'Expiré',
      },
      timeline: {
        title: 'Chronologie',
        opened: 'Litige ouvert',
        evidence: 'Preuve soumise',
        voting: 'Vote en cours',
        resolved: 'Litige résolu',
        appeal_window: 'Délai d’appel ouvert',
        appealed: 'Litige en appel',
        final: 'Décision définitive',
        claim_expired: 'Délai de réclamation expiré',
      },
      parties: {
        title: 'Parties',
        sender: 'Expéditeur',
        recipient: 'Destinataire',
        agent: 'Agent',
        copy: 'Copier l’adresse',
        copied: 'Adresse copiée',
      },
      evidence: {
        title: 'Preuves',
        empty: 'Aucune preuve soumise pour le moment.',
        submittedBy: 'Soumis par {{party}}',
        submittedAt: 'Soumis le {{date}}',
        integrity: {
          label: 'Intégrité',
          verified: 'Vérifié',
          pending: 'Vérification en attente',
          failed: 'Échec de la vérification',
        },
        download: 'Télécharger',
        add: 'Ajouter une preuve',
        upload: 'Téléverser une preuve',
        uploading: 'Téléversement… {{percent}}%',
        uploadSuccess: 'Preuve téléversée avec succès.',
        uploadError: 'Échec du téléversement. Veuillez réessayer.',
        fileTooLarge: 'Le fichier est trop volumineux. Taille maximale : {{size}}.',
        tooManyFiles: 'Limite de preuves atteinte. Vous pouvez soumettre jusqu’à {{count}} éléments.',
        deadlinePassed: 'Le délai pour les preuves est dépassé.',
        limitReached: 'Vous avez atteint la limite de preuves pour ce litige.',
        remaining: '{{count}} soumissions de preuve restantes',
        chooseFile: 'Choisir un fichier',
      },
      appeal: {
        action: 'Faire appel',
        title: 'Faire appel de ce litige',
        description: 'Vous pouvez faire appel tant que le délai d’appel est ouvert.',
        confirm: 'Soumettre l’appel',
        reason: 'Motif de l’appel',
        reasonPlaceholder: 'Expliquez pourquoi vous faites appel…',
        success: 'Appel soumis.',
        error: 'Impossible de soumettre l’appel. Veuillez réessayer.',
        unavailable: 'Les appels ne sont pas disponibles à ce stade.',
        windowClosed: 'Le délai d’appel est clos.',
      },
      claim: {
        action: 'Réclamer',
        title: 'Réclamer les fonds',
        description: 'Le délai de réclamation a expiré. Vous pouvez maintenant réclamer les fonds restants.',
        confirm: 'Réclamer les fonds',
        success: 'Fonds réclamés avec succès.',
        error: 'Impossible de réclamer les fonds. Veuillez réessayer.',
      },
      outcome: {
        title: 'Résultat',
        resolvedInFavourOf: 'Résolu en faveur de {{party}}',
        fundsMoved: 'Fonds transférés',
        amount: 'Montant',
        transaction: 'Voir sur Stellar Explorer',
        noOutcome: 'Aucun résultat enregistré pour le moment.',
      },
      countdown: {
        label: 'Temps restant',
        expired: 'Expiré',
        days: '{{count}}j',
        hours: '{{count}}h',
        minutes: '{{count}}min',
        seconds: '{{count}}s',
      },
      backToList: 'Retour aux litiges',
      notFound: 'Litige introuvable.',
    },
    rewards: {
      title: 'Récompenses',
      subtitle: 'Échangez vos points de fidélité contre des récompenses.',
      balance: {
        label: 'Solde disponible',
        points: '{{count}} points',
      },
      tiers: {
        title: 'Niveaux de récompense',
        empty: 'Aucun niveau de récompense disponible pour le moment.',
        cost: '{{count}} points',
        reward: 'Récompense',
        redeem: 'Échanger',
        nextTier: 'Niveau suivant',
        progress: '{{current}} / {{target}} points',
        maxTier: 'Vous avez atteint le niveau le plus élevé.',
        progressLabel: 'Progression vers le niveau suivant',
      },
      history: {
        title: 'Historique des échanges',
        empty: 'Aucun échange pour le moment.',
        redeemed: '{{reward}} échangé',
        date: 'Date',
        status: 'Statut',
        statuses: {
          pending: 'En attente',
          completed: 'Terminé',
          failed: 'Échoué',
        },
      },
      redeem: {
        title: 'Échanger une récompense',
        description: 'Échanger {{reward}} contre {{cost}} points ?',
        confirm: 'Confirmer l’échange',
        cancel: 'Annuler',
        pinLabel: 'Saisissez votre PIN pour confirmer',
        pinPlaceholder: 'PIN',
        submitting: 'Échange en cours…',
        success: 'Récompense échangée avec succès.',
        error: 'Échec de l’échange. Veuillez réessayer.',
        insufficientBalance: 'Vous n’avez pas assez de points pour cette récompense.',
        invalidPin: 'PIN incorrect. Veuillez réessayer.',
        kycRequired: 'Vérifiez votre identité pour échanger',
        kycDescription: 'La vérification d’identité est requise avant d’échanger des récompenses.',
        kycCta: 'Vérifiez votre identité pour échanger',
      },
      loadError: 'Impossible de charger les récompenses. Veuillez réessayer.',
      retry: 'Réessayer',
    },
  },
  ha: {
    disputes: {
      title: 'Rikice-rikice',
      subtitle: 'Bibiyar rikice-rikicen da ka buɗe ko da suka shafi biyan kuɗinka.',
      empty: 'Ba a sami rikice-rikice ba',
      emptyHint: 'Rikice-rikicen da ka buɗe daga biyan kuɗi za su bayyana a nan.',
      loading: 'Ana loda rikice-rikice…',
      loadError: 'An kasa loda rikice-rikice. Don Allah sake gwadawa.',
      retry: 'Sake gwadawa',
      filters: {
        all: 'Duka',
        status: 'Matsayi',
        searchPlaceholder: 'Nemo ta ID na rikici ko biyan kuɗi',
      },
      status: {
        open: 'Buɗe',
        awaiting_resolution: 'Ana jiran warwarewa',
        appeal_window: 'Lokacin ƙara',
        under_appeal: 'Ana ƙara',
        resolved: 'An warware',
        expired: 'Ya ƙare',
      },
      timeline: {
        title: 'Jerin abubuwan da suka faru',
        opened: 'An buɗe rikici',
        evidence: 'An gabatar da shaida',
        voting: 'Ana jefa ƙuri’a',
        resolved: 'An warware rikici',
        appeal_window: 'An buɗe lokacin ƙara',
        appealed: 'An ƙara rikicin',
        final: 'Hukunci na ƙarshe',
        claim_expired: 'Lokacin da’awa ya ƙare',
      },
      parties: {
        title: 'Masu hannu',
        sender: 'Mai aikawa',
        recipient: 'Mai karɓa',
        agent: 'Wakili',
        copy: 'Kwafi adireshin',
        copied: 'An kwafi adireshin',
      },
      evidence: {
        title: 'Shaida',
        empty: 'Babu shaidar da aka gabatar tukuna.',
        submittedBy: 'An gabatar da {{party}}',
        submittedAt: 'An gabatar {{date}}',
        integrity: {
          label: 'Aminci',
          verified: 'An tabbatar',
          pending: 'Ana jiran tabbatarwa',
          failed: 'Tabbatarwa ta kasa',
        },
        download: 'Sauke',
        add: 'Ƙara shaida',
        upload: 'Loda shaida',
        uploading: 'Ana loda… {{percent}}%',
        uploadSuccess: 'An loda shaidar cikin nasara.',
        uploadError: 'Lodawa ta kasa. Don Allah sake gwadawa.',
        fileTooLarge: 'Fayil ɗin ya yi girma. Matsakaicin girma {{size}}.',
        tooManyFiles: 'An kai iyakar shaida. Za ka iya gabatar da har {{count}} abubuwa.',
        deadlinePassed: 'Lokacin ƙarshe na shaida ya wuce.',
        limitReached: 'Ka kai iyakar shaida don wannan rikici.',
        remaining: 'Sauran gabatarwa {{count}} na shaida',
        chooseFile: 'Zaɓi fayil',
      },
      appeal: {
        action: 'Ƙara',
        title: 'Ƙara wannan rikici',
        description: 'Za ka iya ƙara yayin da lokacin ƙara yake buɗe.',
        confirm: 'Aika ƙara',
        reason: 'Dalilin ƙara',
        reasonPlaceholder: 'Bayyana dalilin da ya sa kake ƙara…',
        success: 'An aika ƙara.',
        error: 'An kasa aika ƙara. Don Allah sake gwadawa.',
        unavailable: 'Ba a samun ƙara a wannan matakin.',
        windowClosed: 'Lokacin ƙara ya rufe.',
      },
      claim: {
        action: 'Da’awa',
        title: 'Da’awa kuɗi',
        description: 'Lokacin da’awa ya ƙare. Yanzu za ka iya da’awar sauran kuɗin.',
        confirm: 'Da’awa kuɗi',
        success: 'An yi da’awar kuɗi cikin nasara.',
        error: 'An kasa da’awar kuɗi. Don Allah sake gwadawa.',
      },
      outcome: {
        title: 'Sakamako',
        resolvedInFavourOf: 'An warware a madadin {{party}}',
        fundsMoved: 'An matsar da kuɗi',
        amount: 'Adadi',
        transaction: 'Duba a Stellar Explorer',
        noOutcome: 'Babu sakamakon da aka rubuta tukuna.',
      },
      countdown: {
        label: 'Sauran lokaci',
        expired: 'Ya ƙare',
        days: '{{count}}k',
        hours: '{{count}}a',
        minutes: '{{count}}m',
        seconds: '{{count}}s',
      },
      backToList: 'Koma zuwa rikice-rikice',
      notFound: 'Ba a sami rikicin ba.',
    },
    rewards: {
      title: 'Lada',
      subtitle: 'Canza maki amincinka don lada.',
      balance: {
        label: 'Sauran ma’auni',
        points: 'Maki {{count}}',
      },
      tiers: {
        title: 'Matakan lada',
        empty: 'Babu matakan lada tukuna.',
        cost: 'Maki {{count}}',
        reward: 'Lada',
        redeem: 'Canza',
        nextTier: 'Mataki na gaba',
        progress: 'Maki {{current}} / {{target}}',
        maxTier: 'Ka kai mataki mafi girma.',
        progressLabel: 'Ci gaba zuwa mataki na gaba',
      },
      history: {
        title: 'Tarihin canzawa',
        empty: 'Babu canzawa tukuna.',
        redeemed: 'An canza {{reward}}',
        date: 'Kwanan wata',
        status: 'Matsayi',
        statuses: {
          pending: 'Ana jira',
          completed: 'An kammala',
          failed: 'Ya kasa',
        },
      },
      redeem: {
        title: 'Canza lada',
        description: 'Canza {{reward}} don maki {{cost}}?',
        confirm: 'Tabbatar da canzawa',
        cancel: 'Soke',
        pinLabel: 'Shigar da PIN ɗinka don tabbatarwa',
        pinPlaceholder: 'PIN',
        submitting: 'Ana canzawa…',
        success: 'An canza lada cikin nasara.',
        error: 'Canzawa ta kasa. Don Allah sake gwadawa.',
        insufficientBalance: 'Ba ka da isassun maki don wannan lada.',
        invalidPin: 'PIN ba daidai ba ne. Don Allah sake gwadawa.',
        kycRequired: 'Tabbatar da asali don canzawa',
        kycDescription: 'Ana buƙatar tabbatar da asali kafin ka canza lada.',
        kycCta: 'Tabbatar da asali don canzawa',
      },
      loadError: 'An kasa loda lada. Don Allah sake gwadawa.',
      retry: 'Sake gwadawa',
    },
  },
  yo: {
    disputes: {
      title: 'Àwọn àríyànjiyàn',
      subtitle: 'Tọpinpin àwọn àríyànjiyàn tí o ṣí tàbí tí ó kan àwọn ìsanwó rẹ.',
      empty: 'Kò sí àríyànjiyàn tí a rí',
      emptyHint: 'Àwọn àríyànjiyàn tí o ṣí láti ìsanwó yóò hàn níbí.',
      loading: 'Ń gbé àwọn àríyànjiyàn wọlé…',
      loadError: 'Kò lè gbé àwọn àríyànjiyàn wọlé. Jọ̀wọ́ gbìyànjú lẹ́ẹ̀kan sí i.',
      retry: 'Gbìyànjú lẹ́ẹ̀kan sí i',
      filters: {
        all: 'Gbogbo',
        status: 'Ipò',
        searchPlaceholder: 'Wá pẹ̀lú ID àríyànjiyàn tàbí ìsanwó',
      },
      status: {
        open: 'Ṣíṣí',
        awaiting_resolution: 'Ń dúró fún ìpinnu',
        appeal_window: 'Àkókò ẹjọ́',
        under_appeal: 'Lábẹ́ ẹjọ́',
        resolved: 'Ti parí',
        expired: 'Ti kọjá',
      },
      timeline: {
        title: 'Ìtẹ̀lé ìṣẹ̀lẹ̀',
        opened: 'A ṣí àríyànjiyàn',
        evidence: 'A fi ẹ̀rí ránṣẹ́',
        voting: 'Ìdìbò ń lọ',
        resolved: 'A parí àríyànjiyàn',
        appeal_window: 'A ṣí àkókò ẹjọ́',
        appealed: 'A fi àríyànjiyàn ẹjọ́',
        final: 'Ìpinnu gbẹ̀yìn',
        claim_expired: 'Àkókò ìbéèrè ti kọjá',
      },
      parties: {
        title: 'Àwọn ẹlẹ́gbẹ́',
        sender: 'Olùránṣẹ́',
        recipient: 'Olùgbà',
        agent: 'Aṣojú',
        copy: 'Ṣe àdàkọ àdírẹ́sì',
        copied: 'A ṣe àdàkọ àdírẹ́sì',
      },
      evidence: {
        title: 'Ẹ̀rí',
        empty: 'Kò sí ẹ̀rí tí a fi ránṣẹ́ síbẹ̀.',
        submittedBy: 'A fi ránṣẹ́ nípasẹ̀ {{party}}',
        submittedAt: 'A fi ránṣẹ́ {{date}}',
        integrity: {
          label: 'Ìdúróṣinṣin',
          verified: 'Ti jẹ́rìí',
          pending: 'Ń dúró fún ìjẹ́rìí',
          failed: 'Ìjẹ́rìí kùnà',
        },
        download: 'Gbé wọlé',
        add: 'Fi ẹ̀rí kún',
        upload: 'Gbé ẹ̀rí wọlé',
        uploading