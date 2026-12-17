// 仅存放公开 origin 及协议选择。不要填写路径、密钥、令牌或连接串。
// 三种运行环境默认共用 220 上的原保险平台公网映射；共享契约预检未通过时，客户端不发送账号、资料或报价数据。
const mappedOrigin = 'https://management.astrogate.online'
module.exports = {
  // 开发者工具默认也走公网映射；需要本机共享联调时，用 tk.devApiOrigin 显式覆盖为回环/私网地址。
  develop: mappedOrigin,
  trial: mappedOrigin,
  release: mappedOrigin,
  sharedOnly: { develop: true, trial: true, release: true },
}
