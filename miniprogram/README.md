# 翱翔车险报价小程序

原生微信小程序，使用微信开发者工具直接导入。默认目标是**原保险平台共享后端**，登录和业务权限由原仓 `apps/insurance-platform-api` 处理。当前完整候选在独立工作树 `D:\xcx\.local\insurance-platform`，不是 220 上已运行的版本。无需为小程序另建用户库或 MySQL 业务库。

## 启动与登录

1. 微信开发者工具导入本目录，核对 `project.config.json` 的 AppID。开发、体验、正式版默认访问 `https://management.astrogate.online/api/v1`。开发版如曾设置本机地址，先退出原账号，在控制台执行 `wx.removeStorageSync('tk.devApiOrigin')` 后重新编译。
2. 微信后台需在 request、uploadFile、downloadFile 三项分别登记 `https://management.astrogate.online`，保持域名校验开启。2026-12-15 体验和正式版离线检查通过；15:29 公网 `GET /api/v1/public/config` 仍返回 404。220 的移动接口尚未发布。预检未通过时客户端不会发送凭据、证件或报价资料。见[环境与发布检查](../docs/MINIPROGRAM-ENV.md)。
3. 预检通过后，只输入原平台的用户名和密码，阅读并同意隐私说明后登录。小程序向 `POST /mini/auth/login` 仅发送 `username` 与 `password`，不指定租户或角色，按服务端返回的 `user` 使用限时会话。通过 `GET /auth/me` 核对当前身份，`POST /auth/logout` 退出。不得将供应商密码、数据库地址或服务端密钥填入客户端。

同机只读联调：先在项目根目录运行 `./scripts/run-shared220.ps1 -Check`，确认本机代理正常。微信开发者工具重新编译开发版，未登录时在首页选择 **连接本机只读服务**，确认后才连接 `127.0.0.1:18083`。配置通过后点 **登录查看**，仅可查询 220 历史报价和订单，不支持建单、算费或证件上传。退出登录后点 **切回正式服务**。切换不沿用旧登录，正式域名 404 时不会自动回退。真机不能使用此本机代理，体验版和正式版忽略开发覆盖；若微信阻止本机访问，请保留域名与证书校验，改用已验收的正式服务。

## 共享页面

- `pages/home`、`pages/login`、`pages/me`：读取服务能力、登录和展示当前租户身份；共享模式不使用微信 code 或演示账号。
- `pages/orders`、`pages/shared-history`：每次进入先从 `/auth/me` 读取身份。普通工作台用户（`workbenchCustomer: true`）历史页只查询 `/shared220/admin/workbench/me/quote-records` 和 `/shared220/admin/workbench/me/orders`（本人近 90 日订单），不上传用户或组织标识，不查询员工历史；接口未开通时不向其他接口回退。员工按原租户功能、角色和组织范围查询。平台操作员不能以小程序身份登录。
- `pages/shared-quote`：复用原平台泰康普通车纯报价接口。本人工作台只在原平台共享契约 `shared220-v1` 同时明确 `readOnly: false`、`quoteOnlyAvailable: true` 和 `workbenchQuoteAvailable: true` 后开放。自动定位唯一的本人工作台，需手动选择本人泰康账号。员工仍按组织和角色报价，两类身份不共用挂起请求。证件识别还需识别与归档双开关；人工核对后保存草稿不会建单。确认建单后冻结版本，按原单目录逐项选险，二次确认算费。结果未知先查原单，不自动重报。
- `pages/shared-motorcycle`：泰康摩托独立纯报价入口。仅原平台 HTTPS 共享服务、本人工作台、`shared220-v1`、`readOnly: false`、`quoteOnlyAvailable: true`、`workbenchMotorcycleQuoteAvailable: true` 同时成立时可用。员工、旧代理和其他保司无此入口。仅支持已登记的个人普通二轮摩托车：手选本人泰康工号，按证件录入初登、发证等资料，手选原指令 120 或 156。120 且身份证地址含“村”时按原规则免税，156 正常计税；指令不作为前端报价或回执金额。
  - 首次确认后 `POST /shared220/quote-only/taikang/motorcycles` 建立原单并冻结版本 1，待准备好后第二次确认才向同一原单 `POST /{id}/coverage` 提交交强险算费。按保司回执展示交强险、车船税及合计。无独立 OCR、投保、核保、开码或支付入口。
  - 建单未收到回执时只按 `GET /idempotency/{key}` 查询；已取得编号后只按 `GET /{id}` 查询。按服务、租户和用户隔离保存原单编号、幂等键与阶段，不保存表单。未决时不重发；已完成或明确停止后另行确认才可新建空白独立单。离线用例见 `tests/shared-motorcycle.test.js`，不代表线上已发布或真机实报已验收。
- 原平台小程序接口已通过本地隔离验证，线上尚未接通。证件识别已接入私网 OCR 代码路径并通过隔离合成图片测试，但未请求真实百度、未做真实生产验收；生产开通前必须同时满足 OCR 与证据归档开关，且不回退到旧识别接口。鑫宝人保普通车在原平台已有独立 `/api/run` 报价逻辑，移动端还缺账号与 `roomid` 绑定、资料版本及任务来源适配。阳光、大地摩托尚未确认可只报价而不连带核保或开码。详见[融合报告与测试证据](../docs/MINIPROGRAM-SHARED-BACKEND-GAP-20261214.md)。

## 旧独立版兼容说明

以下 `wx.login`、演示登录、`/sessions`、客服、积分及申请等流程仅适用于显式连接旧独立开发后端；不是当前共享服务的功能清单，体验版与正式版不会回退到该模式。

小程序已接入本项目用户端 `/api/v1`，登录后通过 `Authorization: Bearer <token>` 调用受保护接口。主要链路如下：

- 登录：`GET /public/config` 判断 demo/live；真实模式由 `wx.login` 获取 code，再交给后端 `POST /auth/wechat` 完成微信会话校验；`POST /auth/login` 仅在后端显式允许的 demo 模式出现。登录后的用户信息由 `GET /auth/me` 获取。
- 报价：`GET /carriers` 获取当前组织可用渠道；`POST /sessions` 建立报价会话；资料通过 `/sessions/{id}/files` 上传、`/sessions/{id}/ocr` 识别、`PUT /sessions/{id}/vehicle` 保存核对结果；`POST /sessions/{id}/quotes` 发起报价。报价规则、车型和地区校验、渠道账号与外部保司调用都在服务端完成，小程序不直连保司或管理后台接口。
- 会话/申请：`/sessions/{id}` 与 `/sessions/{id}/messages` 查询和发送消息；`/files/{fileId}` 下载授权图片；`/orders` 查询订单并提交投保申请；`/auth/me`、`/points`、`/customers` 等按用户权限加载账户信息。
- 安全边界：微信 AppSecret、泰康/其他保司账号和接口凭据只允许存放在服务端。小程序 AppID 可在项目配置中使用，但不得把 AppSecret 或供应商密钥写入小程序源码。

目前只有已启用并完成配置的泰康家用车渠道支持在线报价；货车、摩托车或未就绪渠道会转人工。目录中登记一个渠道不等于它已具备真实报价适配器。开发者工具静态校验或 demo 报价不代表真实保司报价已验收。

### 独立版图片来源与隐私

- 手机相册/拍照：`wx.chooseMedia`，`mediaType:['image']`。
- 微信聊天：`wx.chooseMessageFile`，`type:'image'`。由用户主动在微信提供的选择器中选择群聊或聊天里的图片，不会自动读取群聊。
- 电脑开发者工具：可选择“从电脑选择 / 拖入图片”或“从聊天记录选择图片”，均通过 `wx.chooseMessageFile` 选择图片；本地文件选择器打开后可从资源管理器拖入图片。上传记录分别标记为 `WEB` 或 `CHAT`，不会混淆来源。
- 每次最多四张，单张不超过 10MB；JPG、PNG、WEBP。HEIC 等不支持格式应先转换。
- `wx.requirePrivacyAuthorize` 配合 `onNeedPrivacyAuthorization` 与原生 `agreePrivacyAuthorization` 按钮，用户可拒绝或查看官方隐私指引。
- 需在微信后台《用户隐私保护指引》准确声明资料图片、联系人及相关使用目的。上线主体、客服联系方式、保存周期等由运营方配置及发布。
- 真机调试时，选图失败提示位于“上传资料”下方，不等于已经上传。若为 `112`，管理员按[微信隐私接口对照](https://developers.weixin.qq.com/miniprogram/dev/framework/user-privacy/miniprogram-intro.html)核对当前 AppID 的隐私指引：相册/拍摄对应“选中的照片或视频信息”，聊天选图对应“选中的文件”。若为系统拒绝 `3`，在相册/拍摄入口手动打开微信系统权限设置后重选；不需要申请写入相册的权限，也不要通过自动同意来规避用户选择。[微信公共错误码](https://developers.weixin.qq.com/miniprogram/dev/framework/usability/PublicErrno.html)
- 所有图片访问均经带 Bearer 认证的 `wx.downloadFile`，取得本地临时路径再预览。不把令牌放 URL，不公开证件静态目录。

### 独立版业务限制与防重复

- 只有组织启用、适配器可用且已核验为纯报价的渠道可选。鑫宝普通车、阳光摩托和大地摩托的移动端入口仍未开放，即使旧目录误报 READY 也不可选。摩托车创建会话即人工接待；货车保持同一会话和资料记录并转人工。
- 演示数据明确标注，真实模式配置错误不会降级显示假报价。识别失败打开手填表单，不补造证件信息。
- 每次报价只提交用户当前选定方案，金额输入由“万元”精确转为整数字符串“元”。默认表单保额是可修改的输入建议，不是佣金/积分规则。
- 报价请求等待上限 240 秒，不自动重试。发送前持久保存 pending key 和既有报价 ID；网络结果未知时只允许查询或转人工，避免产生重复外部订单。
- 订单申请沿用同一报价的幂等 key；不调用支付或假装出单。
- 只有人工服务/未知报价的可见会话进行 5 秒轮询，网络失败退避至 15 秒。每次可见会话最多自动接收 5 分钟，超时提供“继续接收”入口；离开/隐藏页面清除定时器。
- 后端负责最终 RBAC、归属隔离、金额、字段和幂等校验；小程序的校验与按钮显示只是交互辅助。

## 验证

```bash
node tests/validate.js
node --test tests/*.test.js
```

离线验证覆盖 JavaScript 语法、页面文件/组件/跳转完整性、WXML 标签和事件处理、金额转换、上传规则、API 认证、报价未知状态不重发、定时器退出。它不替代微信开发者工具编译、AppID/域名验证、iOS/Android 真机的相册/微信群选图验收，也不代表已使用真实泰康账号报价。

## 独立版验收建议

1. 两个不同微信账号登录后互相无法读取会话/图片/订单。
2. 相册、拍照、群聊各上传一张行驶证，取消和拒绝隐私授权后页面仍可用。
3. OCR 成功核对；识别失败手填；验证 VIN、手机号、日期和使用性质。
4. 单交、交三、全面保障各在明确授权且准备好测试资料后单笔验证。
5. 请求中断、报价结果未知不自动新建；刷新后能看到服务端状态。
6. 摩托车从创建会话到客服领取、文字图片、转接和结束；后台订单变更后小程序可见。
7. 提交申请后状态只表示人工办理进度，不冒充已付款/正式出单。
