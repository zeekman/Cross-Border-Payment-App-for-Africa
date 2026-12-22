/**
 * OpenAPI spec for the API, built from the JSDoc `@openapi` blocks in
 * src/routes/*.js and src/app.js.
 *
 * Lives in its own module (not app.js) so the contract tests and
 * scripts/check-frontend-endpoints.js can read the spec without booting the app.
 */
const path = require('path');
const swaggerJsdoc = require('swagger-jsdoc');
const paymentSendValidators = require('../validators/paymentSendValidators');

const swaggerOptions = {
  definition: {
    openapi: '3.1.0',
    info: {
      title: 'AfriPay API',
      version: '1.0.0',
      description: 'Cross-Border Payment App API on Stellar Network. Authenticated with JWT Bearer tokens.',
      contact: {
        name: 'AfriPay API Support',
        email: 'support@afripay.app'
      }
    },
    servers: [
      {
        url: `${process.env.NODE_ENV === 'production' ? 'https' : 'http'}://${process.env.HOST || 'localhost:5000'}`,
        description: 'Development/Production server'
      }
    ],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT'
        }
      },
      schemas: {
        Error: {
          type: 'object',
          properties: {
            error: {
              type: 'string'
            },
            errors: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  msg: { type: 'string' },
                  param: { type: 'string' }
                }
              }
            }
          }
        },
        // Derived directly from the express-validator field spec in
        // validators/paymentSendValidators.js so the docs cannot drift from
        // what the runtime validators actually accept.
        PaymentSendRequest: paymentSendValidators.openApiSchema
      }
    }
  },
  // Absolute globs: the previous relative './src/routes/*.js' only resolved
  // when run from backend/, and app.js's own @openapi blocks were never scanned.
  apis: [
    path.join(__dirname, '../routes/*.js'),
    path.join(__dirname, '../app.js')
  ]
};

module.exports = swaggerJsdoc(swaggerOptions);
