module.exports = function generateStellarToml() {
  const isTestnet = process.env.STELLAR_NETWORK !== 'mainnet';
  const networkPassphrase = isTestnet
    ? 'Test SDF Network ; September 2015'
    : 'Public Global Stellar Network ; September 2015';
  const domain = process.env.FEDERATION_DOMAIN || 'afripay.com';
  const horizonUrl = process.env.STELLAR_HORIZON_URL || 'https://horizon-testnet.stellar.org';
  const quoteServerEnabled = process.env.SEP38_ENABLED !== 'false';
  const quoteServerUrl = process.env.ANCHOR_QUOTE_SERVER || `https://${domain}/api/sep38`;
  const webAuthDomain = process.env.SEP10_WEB_AUTH_DOMAIN || process.env.SEP10_HOME_DOMAIN || 'afripay.app';
  const webAuthEndpoint = process.env.SEP10_WEB_AUTH_ENDPOINT || `https://${webAuthDomain}/api/sep10/challenge`;
  let signingKey = process.env.SEP10_SIGNING_KEY || '';
  if (!signingKey && process.env.SEP10_SIGNING_SECRET) {
    try {
      signingKey = require('@stellar/stellar-sdk').Keypair.fromSecret(process.env.SEP10_SIGNING_SECRET).publicKey();
    } catch { signingKey = ''; }
  }

  return `# AfriPay Stellar Configuration
FEDERATION_SERVER = "https://${domain}/api/payments/resolve-federation?q={q}&type={type}"
HORIZON_SERVER = "${horizonUrl}"
NETWORK_PASSPHRASE = "${networkPassphrase}"
${quoteServerEnabled ? `ANCHOR_QUOTE_SERVER = "${quoteServerUrl}"\n` : ''}
WEB_AUTH_ENDPOINT = "${webAuthEndpoint}"
SIGNING_KEY = "${signingKey}"

[[CURRENCIES]]
code = "XLM"
issuer = "native"
name = "Stellar Lumens"
desc = "Native Stellar asset"

[[CURRENCIES]]
code = "USDC"
issuer = "${process.env.USDC_ISSUER || 'GBBD47UZQ5SYWDRR646Z5A6PHORATE4MQ5GZPMRNQE34UFNKSUWFM7V'}"
name = "USD Coin"
desc = "USD Coin on Stellar"

[DOCUMENTATION]
ORG_NAME = "AfriPay"
ORG_URL = "https://${domain}"
ORG_DESCRIPTION = "Cross-border remittance platform for Africa"
ORG_LOGO = "https://${domain}/logo.png"
ORG_SUPPORT_EMAIL = "support@${domain}"

[PRINCIPALS]
name = "AfriPay Admin"
email = "admin@${domain}"
`;
};
