'use strict';
/** Geo (Phase E): the service, the provider interface and the adapters. See service.js. */
module.exports = {
  ...require('./service'),
  ...require('./provider'),
  ...require('./tile-protocol'),
};
