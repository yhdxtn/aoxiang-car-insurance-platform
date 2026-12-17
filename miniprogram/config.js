const origins = require('./api-origins')
const { runtimeTarget } = require('./utils/api-environment')

module.exports = {
  get apiBaseUrl() {
    return this.apiTarget.base
  },
  get apiTarget() {
    return runtimeTarget(typeof wx === 'undefined' ? undefined : wx, origins)
  },
  requestTimeout: 20000,
  quoteTimeout: 240000,
  maxImageBytes: 10 * 1024 * 1024,
  customerServicePhone: '',
}
