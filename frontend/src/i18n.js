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
 * Normalises a language tag to one of the supported base locales.
 * Falls back to 'en' for unknown or missing values.
 */
export function normalizeLocale(language) {
  const base = String(language || '').toLowerCase().split('-')[0];
  return SUPPORTED_LANGUAGES.includes(base) ? base : 'en';
}

/**
 * Returns the locale currently active in i18next, normalised to a supported
 * base language. Used by `useFormatters()` and the Intl-based helpers so that
 * number, currency and date formatting always follow the active language.
 */
export function getActiveLocale() {
  const current = i18n?.resolvedLanguage || i18n?.language || initialLanguage;
  return normalizeLocale(current);
}

/**
 * Subscribes to language changes. Returns an unsubscribe function.
 * The callback receives the normalised active locale.
 */
export function subscribeToLocaleChange(callback) {
  if (typeof callback !== 'function') return () => {};
  const handler = (lng) => callback(normalizeLocale(lng));
  i18n.on('languageChanged', handler);
  return () => i18n.off('languageChanged', handler);
}

/**
 * Persists the language choice and switches i18next, emitting the
 * `languageChanged` event that `useFormatters()` listens to.
 */
export function setActiveLanguage(language) {
  const next = normalizeLocale(language);
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem('afripay_lang', next);
    } catch {
      // Storage may be unavailable (private mode); ignore.
    }
  }
  return i18n.changeLanguage(next);
}

/**
 * Returns true when the active locale is right-to-left.
 */
export function isRtlLocale(language = getActiveLocale()) {
  return RTL_LOCALES.includes(normalizeLocale(language));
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
    admin: {
      nav: {
        overview: 'Overview',
        kyc: 'KYC review',
        fees: 'Fees',
        fraudRules: 'Fraud rules',
        aml: 'AML',
        corridors: 'Corridors',
        monitoring: 'Monitoring cases',
        auditLog: 'Audit log',
        geoDenials: 'Geo denials',
        support: 'Support',
      },
      common: {
        loading: 'Loading…',
        loadError: 'Could not load data. Please try again.',
        retry: 'Retry',
        cancel: 'Cancel',
        confirm: 'Confirm',
        save: 'Save',
        close: 'Close',
        search: 'Search',
        filter: 'Filter',
        apply: 'Apply',
        reset: 'Reset',
        previous: 'Previous',
        next: 'Next',
        page: 'Page {{page}} of {{total}}',
        empty: 'Nothing to show yet.',
        actions: 'Actions',
        status: 'Status',
        createdAt: 'Created',
        updatedAt: 'Updated',
        user: 'User',
        amount: 'Amount',
        reason: 'Reason',
        reasonRequired: 'A reason is required.',
        confirmTitle: 'Confirm action',
        confirmDescription: 'Are you sure you want to continue?',
        successToast: 'Action completed successfully.',
        errorToast: 'Action failed. Please try again.',
        diffTitle: 'Changes to apply',
        noChanges: 'No changes detected.',
        viewDetails: 'View details',
        forbidden: 'You do not have permission to view this page.',
      },
      kyc: {
        title: 'KYC review',
        subtitle: 'Review pending identity verification submissions.',
        queueTitle: 'Pending submissions',
        columns: {
          user: 'User',
          tier: 'Tier requested',
          submittedAt: 'Submitted',
          country: 'Country',
          aml: 'AML screening',
          status: 'Status',
        },
        amlSummary: {
          clear: 'Clear',
          review: 'Needs review',
          hit: 'Potential match',
        },
        tier: {
          tier1: 'Tier 1',
          tier2: 'Tier 2',
          tier3: 'Tier 3',
        },
        review: {
          title: 'Review submission',
          fields: 'Submitted fields',
          document: 'Document',
          documentLoading: 'Loading document…',
          documentError: 'Could not load the document.',
          documentUnsupported: 'This document type cannot be previewed.',
          openInNewTab: 'Open in new tab',
          close: 'Close review',
          attestation: {
            label: 'On-chain attestation',
            pending: 'Pending',
            attested: 'Attested',
            failed: 'Failed',
            retry: 'Retry attestation',
          },
        },
        approve: {
          action: 'Approve',
          title: 'Approve KYC submission',
          description: 'Approve {{user}} for the selected tier.',
          tierLabel: 'Tier',
          validityLabel: 'Valid for (days)',
          confirm: 'Approve submission',
          success: 'KYC submission approved.',
          error: 'Could not approve the submission. Please try again.',
        },
        revoke: {
          action: 'Reject / Revoke',
          title: 'Reject or revoke KYC',
          description: 'Provide a reason for rejecting or revoking {{user}}.',
          reasonLabel: 'Reason',
          reasonPlaceholder: 'Explain why this submission is rejected or revoked…',
          confirm: 'Revoke verification',
          success: 'KYC verification revoked.',
          error: 'Could not revoke the verification. Please try again.',
        },
        auditTrail: {
          title: 'Audit trail',
          empty: 'No audit entries yet.',
          actor: 'Actor',
          action: 'Action',
          at: 'When',
        },
      },
      fees: {
        title: 'Fee configuration',
        subtitle: 'Manage current and scheduled fee configurations.',
        current: 'Current configuration',
        scheduled: 'Scheduled configurations',
        history: 'History',
        historyDiff: 'History diff',
        create: 'Create fee config',
        schedule: 'Schedule fee config',
        bps: 'Fee (bps)',
        bpsHint: 'Between 0 and 10000 basis points.',
        effectiveAt: 'Effective date',
        effectiveAtHint: 'Must be in the future.',
        preview: 'Fee preview',
        previewSample: 'Fee on {{amount}}',
        validation: {
          bpsRange: 'Fee must be between 0 and 10000 bps.',
          effectiveFuture: 'Effective date must be in the future.',
        },
        success: 'Fee configuration saved.',
        error: 'Could not save the fee configuration.',
      },
      fraudRules: {
        title: 'Fraud rules',
        subtitle: 'Configure rules used to detect fraudulent activity.',
        create: 'Create rule',
        edit: 'Edit rule',
        shadowMode: 'Shadow mode',
        shadowModeHint: 'When enabled, rules are evaluated but not enforced.',
        shadowReport: 'Shadow report',
        wouldHaveBlocked: 'Would have blocked',
        ruleName: 'Rule name',
        condition: 'Condition',
        threshold: 'Threshold',
        enabled: 'Enabled',
        success: 'Fraud rule saved.',
        error: 'Could not save the fraud rule.',
      },
      aml: {
        title: 'AML overrides',
        subtitle: 'Review and manage AML screening overrides.',
        override: 'Override',
        overrideAction: 'Apply override',
        success: 'AML override applied.',
        error: 'Could not apply the AML override.',
      },
      corridors: {
        title: 'Corridors',
        subtitle: 'Manage supported payment corridors.',
        corridor: 'Corridor',
        source: 'Source',
        destination: 'Destination',
        enabled: 'Enabled',
        update: 'Update corridor',
        success: 'Corridor updated.',
        error: 'Could not update the corridor.',
      },
      monitoring: {
        title: 'Transaction monitoring cases',
        subtitle: 'Investigate flagged transactions.',
        caseId: 'Case ID',
        severity: 'Severity',
        assignee: 'Assignee',
        openCase: 'Open case',
        empty: 'No monitoring cases found.',
      },
      auditLog: {
        title: 'Audit log',
        subtitle: 'Review administrative actions.',
        actor: 'Actor',
        action: 'Action',
        target: 'Target',
        timestamp: 'Timestamp',
        empty: 'No audit entries found.',
      },
      geoDenials: {
        title: 'Geo denials',
        subtitle: 'Review requests denied by geo restrictions.',
        country: 'Country',
        endpoint: 'Endpoint',
        deniedAt: 'Denied at',
        empty: 'No geo denials found.',
      },
      support: {
        title: 'Support tickets',
        subtitle: 'Respond to user support requests.',
        ticket: 'Ticket',
        subject: 'Subject',
        reply: 'Reply',
        replyPlaceholder: 'Write a reply…',
        send: 'Send reply',
        success: 'Reply sent.',
        error: 'Could not send the reply.',
        empty: 'No support tickets found.',
      },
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
    admin: {
      nav: {
        overview: 'Muhtasari',
        kyc: 'Ukaguzi wa KYC',
        fees: 'Ada',
        fraudRules: 'Kanuni za udanganyifu',
        aml: 'AML',
        corridors: 'Njia za malipo',
        monitoring: 'Kesi za ufuatiliaji',
        auditLog: 'Kumbukumbu za ukaguzi',
        geoDenials: 'Kataa za kijiografia',
        support: 'Msaada',
      },
      common: {
        loading: 'Inapakia…',
        loadError: 'Imeshindwa kupakia data. Tafadhali jaribu tena.',
        retry: 'Jaribu tena',
        cancel: 'Ghairi',
        confirm: 'Thibitisha',
        save: 'Hifadhi',
        close: 'Funga',
        search: 'Tafuta',
        filter: 'Chuja',
        apply: 'Tumia',
        reset: 'Weka upya',
        previous: 'Iliyopita',
        next: 'Inayofuata',
        page: 'Ukurasa {{page}} wa {{total}}',
        empty: 'Hakuna kitu cha kuonyesha bado.',
        actions: 'Vitendo',
        status: 'Hali',
        createdAt: 'Imeundwa',
        updatedAt: 'Imesasishwa',
        user: 'Mtumiaji',
        amount: 'Kiasi',
        reason: 'Sababu',
        reasonRequired: 'Sababu inahitajika.',
        confirmTitle: 'Thibitisha kitendo',
        confirmDescription: 'Una uhakika unataka kuendelea?',
        successToast: 'Kitendo kimekamilika kwa mafanikio.',
        errorToast: 'Kitendo kimeshindikana. Tafadhali jaribu tena.',
        diffTitle: 'Mabadiliko yatakayotumika',
        noChanges: 'Hakuna mabadiliko yaliyogunduliwa.',
        viewDetails: 'Tazama maelezo',
        forbidden: 'Huna ruhusa ya kuona ukurasa huu.',
      },
      kyc: {
        title: 'Ukaguzi wa KYC',
        subtitle: 'Kagua maombi ya uthibitisho wa utambulisho yanayosubiri.',
        queueTitle: 'Maombi yanayosubiri',
        columns: {
          user: 'Mtumiaji',
          tier: 'Ngazi iliyoombwa',
          submittedAt: 'Imewasilishwa',
          country: 'Nchi',
          aml: 'Uchunguzi wa AML',
          status: 'Hali',
        },
        amlSummary: {
          clear: 'Safi',
          review: 'Inahitaji ukaguzi',
          hit: 'Kunaweza kufanana',
        },
        tier: {
          tier1: 'Ngazi 1',
          tier2: 'Ngazi 2',
          tier3: 'Ngazi 3',
        },
        review: {
          title: 'Kagua maombi',
          fields: 'Taarifa zilizowasilishwa',
          document: 'Hati',
          documentLoading: 'Inapakia hati…',
          documentError: 'Imeshindwa kupakia hati.',
          documentUnsupported: 'Aina hii ya hati haiwezi kuonyeshwa.',
          openInNewTab: 'Fungua kwenye kichupo kipya',
          close: 'Funga ukaguzi',
          attestation: {
            label: 'Uthibitisho wa mnyororo',
            pending: 'Inasubiri',
            attested: 'Imethibitishwa',
            failed: 'Imeshindikana',
            retry: 'Jaribu uthibitisho tena',
          },
        },
        approve: {
          action: 'Idhinisha',
          title: 'Idhinisha maombi ya KYC',
          description: 'Idhinisha {{user}} kwa ngazi iliyochaguliwa.',
          tierLabel: 'Ngazi',
          validityLabel: 'Ni halali kwa (siku)',
          confirm: 'Idhinisha maombi',
          success: 'Maombi ya KYC yameidhinishwa.',
          error: 'Imeshindwa kuidhinisha maombi. Tafadhali jaribu tena.',
        },
        revoke: {
          action: 'Kataa / Batilisha',
          title: 'Kataa au batilisha KYC',
          description: 'Toa sababu ya kukataa au kubatilisha {{user}}.',
          reasonLabel: 'Sababu',
          reasonPlaceholder: 'Eleza kwa nini maombi haya yanakataliwa au kubatilishwa…',
          confirm: 'Batilisha uthibitisho',
          success: 'Uthibitisho wa KYC umebatilishwa.',
          error: 'Imeshindwa kubatilisha uthibitisho. Tafadhali jaribu tena.',
        },
        auditTrail: {
          title: 'Kumbukumbu za ukaguzi',
          empty: 'Hakuna kumbukumbu bado.',
          actor: 'Mtekelezaji',
          action: 'Kitendo',
          at: 'Lini',
        },
      },
      fees: {
        title: 'Usanidi wa ada',
        subtitle: 'Dhibiti usanidi wa ada wa sasa na uliopangwa.',
        current: 'Usanidi wa sasa',
        scheduled: 'Usanidi uliopangwa',
        history: 'Historia',
        historyDiff: 'Tofauti ya historia',
        create: 'Unda usanidi wa ada',
        schedule: 'Panga usanidi wa ada',
        bps: 'Ada (bps)',
        bpsHint: 'Kati ya pointi 0 na 10000 za msingi.',
        effectiveAt: 'Tarehe ya kuanza',
        effectiveAtHint: 'Lazima iwe baadaye.',
        preview: 'Onyesho la ada',
        previewSample: 'Ada kwa {{amount}}',
        validation: {
          bpsRange: 'Ada lazima iwe kati ya 0 na 10000 bps.',
          effectiveFuture: 'Tarehe ya kuanza lazima iwe baadaye.',
        },
        success: 'Usanidi wa ada umehifadhiwa.',
        error: 'Imeshindwa kuhifadhi usanidi wa ada.',
      },
      fraudRules: {
        title: 'Kanuni za udanganyifu',
        subtitle: 'Sanidi kanuni za kugundua shughuli za udanganyifu.',
        create: 'Unda kanuni',
        edit: 'Hariri kanuni',
        shadowMode: 'Hali ya kivuli',
        shadowModeHint: 'Ikiwashwa, kanuni hutathminiwa lakini hazitekelezwi.',
        shadowReport: 'Ripoti ya kivuli',
        wouldHaveBlocked: 'Zingezuia',
        ruleName: 'Jina la kanuni',
        condition: 'Sharti',
        threshold: 'Kiwango',
        enabled: 'Imewashwa',
        success: 'Kanuni ya udanganyifu imehifadhiwa.',
        error: 'Imeshindwa kuhifadhi kanuni ya udanganyifu.',
      },
      aml: {
        title: 'Ubatilishaji wa AML',
        subtitle: 'Kagua na dhibiti ubatilishaji wa uchunguzi wa AML.',
        override: 'Batilisha',
        overrideAction: 'Tumia ubatilishaji',
        success: 'Ubatilishaji wa AML umetumika.',
        error: 'Imeshindwa kutumia ubatilishaji wa AML.',
      },
      corridors: {
        title: 'Njia za malipo',
        subtitle: 'Dhibiti njia za malipo zinazotumika.',
        corridor: 'Njia',
        source: 'Chanzo',
        destination: 'Marudio',
        enabled: 'Imewashwa',
        update: 'Sasisha njia',
        success: 'Njia imesasishwa.',
        error: 'Imeshindwa kusasisha njia.',
      },
      monitoring: {
        title: 'Kesi za ufuatiliaji wa miamala',
        subtitle: 'Chunguza miamala iliyotiwa alama.',
        caseId: 'Kitambulisho cha kesi',
        severity: 'Ukali',
        assignee: 'Mteule',
        openCase: 'Fungua kesi',
        empty: 'Hakuna kesi za ufuatiliaji zilizopatikana.',
      },
      auditLog: {
        title: 'Kumbukumbu za ukaguzi',
        subtitle: 'Kagua vitendo vya kiutawala.',
        actor: 'Mtekelezaji',
        action: 'Kitendo',
        target: 'Lengo',
        timestamp: 'Muda',
        empty: 'Hakuna kumbukumbu za ukaguzi zilizopatikana.',
      },
      geoDenials: {
        title: 'Kataa za kijiografia',
        subtitle: 'Kagua maombi yaliyokataliwa kwa vikwazo vya kijiografia.',
        country: 'Nchi',
        endpoint: 'Kituo',
        deniedAt: 'Ilikataliwa',
        empty: 'Hakuna kataa za kijiografia zilizopatikana.',
      },
      support: {
        title: 'Tiketi za msaada',
        subtitle: 'Jibu maombi ya msaada ya watumiaji.',
        ticket: 'Tiketi',
        subject: 'Mada',
        reply: 'Jibu',
        replyPlaceholder: 'Andika jibu…',
        send: 'Tuma jibu',
        success: 'Jibu limetumwa.',
        error: 'Imeshindwa kutuma jibu.',
        empty: 'Hakuna tiketi za msaada zilizopatikana.',
      },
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
    admin: {
      nav: {
        overview: 'Vue d’ensemble',
        kyc: 'Vérification KYC',
        fees: 'Frais',
        fraudRules: 'Règles anti-fraude',
        aml: 'LBC/FT',
        corridors: 'Corridors',
        monitoring: 'Cas de surveillance',
        auditLog: 'Journal d’audit',
        geoDenials: 'Refus géographiques',
        support: 'Support',
      },
      common: {
        loading: 'Chargement…',
        loadError: 'Impossible de charger les données. Veuillez réessayer.',
        retry: 'Réessayer',
        cancel: 'Annuler',
        confirm: 'Confirmer',
        save: 'Enregistrer',
        close: 'Fermer',
        search: 'Rechercher',
        filter: 'Filtrer',
        apply: 'Appliquer',
        reset: 'Réinitialiser',
        previous: 'Précédent',
        next: 'Suivant',
        page: 'Page {{page}} sur {{total}}',
        empty: 'Rien à afficher pour le moment.',
        actions: 'Actions',
        status: 'Statut',
        createdAt: 'Créé le',
        updatedAt: 'Mis à jour le',
        user: 'Utilisateur',
        amount: 'Montant',
        reason: 'Motif',
        reasonRequired: 'Un motif est requis.',
        confirmTitle: 'Confirmer l’action',
        confirmDescription: 'Voulez-vous vraiment continuer ?',
        successToast: 'Action effectuée avec succès.',
        errorToast: 'L’action a échoué. Veuillez réessayer.',
        diffTitle: 'Modifications à appliquer',
        noChanges: 'Aucune modification détectée.',
        viewDetails: 'Voir les détails',
        forbidden: 'Vous n’avez pas la permission de voir cette page.',
      },
      kyc: {
        title: 'Vérification KYC',
        subtitle: 'Examinez les demandes de vérification d’identité en attente.',
        queueTitle: 'Demandes en attente',
        columns: {
          user: 'Utilisateur',
          tier: 'Niveau demandé',
          submittedAt: 'Soumis le',
          country: 'Pays',
          aml: 'Contrôle LBC/FT',
          status: 'Statut',
        },
        amlSummary: {
          clear: 'Aucun signalement',
          review: 'À examiner',
          hit: 'Correspondance potentielle',
        },
        tier: {
          tier1: 'Niveau 1',
          tier2: 'Niveau 2',
          tier3: 'Niveau 3',
        },
        review: {
          title: 'Examiner la demande',
          fields: 'Champs soumis',
          document: 'Document',
          documentLoading: 'Chargement du document…',
          documentError: 'Impossible de charger le document.',
          documentUnsupported: 'Ce type de document ne peut pas être prévisualisé.',
          openInNewTab: 'Ouvrir dans un nouvel onglet',
          close: 'Fermer l’examen',
          attestation: {
            label: 'Attestation on-chain',
            pending: 'En attente',
            attested: 'Attestée',
            failed: 'Échouée',
            retry: 'Réessayer l’attestation',
          },
        },
        approve: {
          action: 'Approuver',
          title: 'Approuver la demande KYC',
          description: 'Approuver {{user}} pour le niveau sélectionné.',
          tierLabel: 'Niveau',
          validityLabel: 'Valable pendant (jours)',
          confirm: 'Approuver la demande',
          success: 'Demande KYC approuvée.',
          error: 'Impossible d’approuver la demande. Veuillez réessayer.',
        },
        revoke: {
          action: 'Rejeter / Révoquer',
          title: 'Rejeter ou révoquer le KYC',
          description: 'Indiquez un motif pour rejeter ou révoquer {{user}}.',
          reasonLabel: 'Motif',
          reasonPlaceholder: 'Expliquez pourquoi cette demande est rejetée ou révoquée…',
          confirm: 'Révoquer la vérification',
          success: 'Vérification KYC révoquée.',
          error: 'Impossible de révoquer la vérification. Veuillez réessayer.',
        },
        auditTrail: {
          title: 'Journal d’audit',
          empty: 'Aucune entrée d’audit pour le moment.',
          actor: 'Acteur',
          action: 'Action',
          at: 'Quand',
        },
      },
      fees: {
        title: 'Configuration des frais',
        subtitle: 'Gérez les configurations de frais actuelles et planifiées.',
        current: 'Configuration actuelle',
        scheduled: 'Configurations planifiées',
        history: 'Historique',
        historyDiff: 'Diff de l’historique',
        create: 'Créer une configuration',
        schedule: 'Planifier une configuration',
        bps: 'Frais (bps)',
        bpsHint: 'Entre 0 et 10000 points de base.',
        effectiveAt: 'Date d’effet',
        effectiveAtHint: 'Doit être dans le futur.',
        preview: 'Aperçu des frais',
        previewSample: 'Frais sur {{amount}}',
        validation: {
          bpsRange: 'Les frais doivent être entre 0 et 10000 bps.',
          effectiveFuture: 'La date d’effet doit être dans le futur.',
        },
        success: 'Configuration des frais enregistrée.',
        error: 'Impossible d’enregistrer la configuration des frais.',
      },
      fraudRules: {
        title: 'Règles anti-fraude',
        subtitle: 'Configurez les règles de détection de fraude.',
        create: 'Créer une règle',
        edit: 'Modifier la règle',
        shadowMode: 'Mode observation',
        shadowModeHint: 'Si activé, les règles sont évaluées mais pas appliquées.',
        shadowReport: 'Rapport d’observation',
        wouldHaveBlocked: 'Auraient été bloquées',
        ruleName: 'Nom de la règle',
        condition: 'Condition',
        threshold: 'Seuil',
        enabled: 'Activée',
        success: 'Règle anti-fraude enregistrée.',
        error: 'Impossible d’enregistrer la règle anti-fraude.',
      },
      aml: {
        title: 'Dérogations LBC/FT',
        subtitle: 'Examinez et gérez les dérogations de contrôle LBC/FT.',
        override: 'Dérogation',
        overrideAction: 'Appliquer la dérogation',
        success: 'Dérogation LBC/FT appliquée.',
        error: 'Impossible d’appliquer la dérogation LBC/FT.',
      },
      corridors: {
        title: 'Corridors',
        subtitle: 'Gérez les corridors de paiement pris en charge.',
        corridor: 'Corridor',
        source: 'Source',
        destination: 'Destination',
        enabled: 'Activé',
        update: 'Mettre à jour le corridor',
        success: 'Corridor mis à jour.',
        error: 'Impossible de mettre à jour le corridor.',
      },
      monitoring: {
        title: 'Cas de surveillance des transactions',
        subtitle: 'Enquêtez sur les transactions signalées.',
        caseId: 'ID du cas',
        severity: 'Gravité',
        assignee: 'Assigné à',
        openCase: 'Ouvrir le cas',
        empty: 'Aucun cas de surveillance trouvé.',
      },
      auditLog: {
        title: 'Journal d’audit',
        subtitle: 'Consultez les actions administratives.',
        actor: 'Acteur',
        action: 'Action',
        target: 'Cible',
        timestamp: 'Horodatage',
        empty: 'Aucune entrée d’audit trouvée.',
      },
      geoDenials: {
        title: 'Refus géographiques',
        subtitle: 'Consultez les requêtes refusées par les restrictions géographiques.',
        country: 'Pays',
        endpoint: 'Point de terminaison',
        deniedAt: 'Refusé le',
        empty: 'Aucun refus géographique trouvé.',
      },
      support: {
        title: 'Tickets de support',
        subtitle: 'Répondez aux demandes de support des utilisateurs.',
        ticket: 'Ticket',
        subject: 'Objet',
        reply: 'Répondre',
        replyPlaceholder: 'Écrivez une réponse…',
        send: 'Envoyer la réponse',
        success: 'Réponse envoyée.',
        error: 'Impossible d’envoyer la réponse.',
        empty: 'Aucun ticket de support trouvé.',
      },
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