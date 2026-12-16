# <img src="app/web/static/assets/mailai-icon-256.png" width="42" alt="" align="absmiddle"> MailAI · 本地优先的 AI 邮件客户端

MailAI 是一款开源邮件客户端，通过 IMAP 和 SMTP 直连多个邮箱。**收发、搜索和基础风险检查无需 AI。** 接入模型后，可以让「小邮」对照原信和附件整理要点、起草回复、跟进项目。

[下载安装](#下载安装) · [国内镜像][mirror] · [首次使用](#首次使用) · [小邮](#使用小邮) · [隐私](#数据与隐私) · [源码](#从源码运行)

当前版本：**v2026.12.23** [发布说明](docs/发布-v2026.12.23-本地技能运行与周报智能复核.md) · [完整版本历史][history]

本次更新：通用技能支持声明本地脚本入口，营销周报新增签名发布与可选 AI 深度复核，并支持技能版本回退。小邮宽屏布局和扩展窗口同步优化。

![MailAI 工作台，左侧是邮箱和邮件列表，中间是采购合同原信，右侧是小邮提取的两项待确认事项和回复草稿](docs/screenshots/mailai-workspace.png)

*点击「问小邮」，对照原信核对回复草稿。图中邮件和对话均为模拟数据。*

## 下载安装

| 平台 | 适用设备 | 下载与说明 |
| --- | --- | --- |
| Windows | Windows 10 / 11 · x64 | [EXE 安装程序][windows] |
| macOS | Apple 芯片（M 系列） | [PKG 安装程序][mac-arm-pkg] · [DMG 镜像][mac-arm-dmg] |
| macOS | Intel 芯片 | [PKG 安装程序][mac-intel-pkg] · [DMG 镜像][mac-intel-dmg] |
| Linux | x64 | [AppImage][linux]，添加执行权限后运行 |
| Android | Android 10 及以上 · 正式版 **1.5.0** | [下载 APK][android] · [国内 APK][android-cn] · [使用说明](mobile/android/README.md) |
| iPhone / iPad | iOS 18 及以上 · 首版测试中 | [测试安装](mobile/ios/INSTALL.md)需自行签名，详见 [iOS 说明](mobile/ios/README.md) |

**桌面安装与升级**　可从 [GitHub 发布页][latest] 或 [AtomGit 国内镜像][mirror] 下载安装包，按发布页提供的 SHA-256 校验值核对文件。macOS 应用使用固定自签名证书，未经 Apple 公证。Windows 和 macOS 首次打开时可能提示核实来源。已有用户可在「设置 → 关于与隐私 → 检查更新」升级。

**手机独立使用**　Android 和 iOS 客户端直接连接邮箱，电脑关机后也能收发邮件。各端独立发布，功能以对应平台说明为准。下文介绍 Web 和桌面端。

## 首次使用

1. **连接邮箱**　打开「设置 → 邮箱账号」，按服务商要求开启 IMAP / SMTP 并获取客户端授权码。Google 和 Microsoft 账号也可通过官方登录入口授权。
2. **试一次搜索**　等待首批邮件同步后，在搜索框输入 `is:unread has:attachment`，查找带附件的未读邮件。找不到旧邮件时，先检查当前邮箱、文件夹和已同步的日期范围。
3. **按需连接模型**　在「设置 → AI 服务」选择服务商或自部署接口，核对服务地址、模型名称和 API Key，点击「验证并保存」。邮箱授权码和模型密钥分别配置。接入前请先了解[哪些内容会发给模型](#数据与隐私)。

随时可在「设置 → 使用帮助」继续引导，或查阅[新用户指南](docs/新用户引导与功能指南.md)。

## 日常邮件处理

| 你想做什么 | 可以这样操作 |
| --- | --- |
| 查找一封旧邮件 | 在「所有收件箱」跨账号查找，或切到单个邮箱。支持姓名拼音、正文和附件内容搜索，可组合 `from:`、`subject:`、`after:`、`filename:` 等条件。 |
| 减少通知干扰 | 批量整理订阅和通知邮件，为后续来信设置归档、已读、星标或标签规则。 |
| 跟进回复和会议 | 在[待办中心 → 待处理](docs/待处理与小邮气泡.md)核对原信、加入待办或稍后提醒。已发邮件可设置未回复提醒，日程时间线可查看截止日期和会议冲突。 |
| 核对可疑来信 | 打开「安全结果」，查看发件人身份、链接跳转、附件类型和历史往来的异常。可选择仅观察、人工确认或自动处置。 |
| 减少发信失误 | 写信时检查遗漏的附件、敏感信息和外部收件人。大附件可使用自己的腾讯云 COS 私有存储桶生成临时下载链接。 |
| 迁入或整理旧邮件 | 将 Foxmail 导出的 EML、MBOX 或邮件目录[导入本地归档](docs/Foxmail旧邮件导入.md)。若要腾出邮箱空间，先了解[清理服务器邮件](docs/服务器邮件清理.md)对其他设备的影响。 |

## 使用小邮

在邮件中点击「问小邮」，或打开小邮面板。按 `⌘K`（macOS）或 `Ctrl+K`（Windows / Linux）可搜索常用命令。

| 入口 | 试一试 |
| --- | --- |
| **对话** | 问“这封邮件要求我在什么时候交什么？”根据回答回看[原信和附件](docs/小邮附件阅读与连续追问.md)，也可以[填写附件并生成回复草稿](docs/assistant-document-reply.md)。 |
| **简报** | 开始一天的工作时，查看今天要做、仍待确认和需要跟进的事项，点击来源核对详情。 |
| **任务** | 为每周收集的材料建立[持续任务](docs/小邮持续任务.md)，核对提交名单和截止时间，查看谁还没交，按需生成催交草稿。 |
| **技能** | 在当前邮箱安装精选技能，或导入 `SKILL.md`、文件夹和 ZIP 包。在对话框输入 `/` 指定技能。参见[安装、更新和权限说明](docs/小邮技能库.md)。 |
| **成果** | 把回答存入成果中心，按标题查找、固定常用报告、对比两次结果，再回到来源邮件核对。 |

**定时任务**需要桌面程序或 Web 服务保持运行。电脑休眠或应用退出后，恢复时只补最近一次。任务不会自动发信。发送草稿前，请核对收件人、正文和附件。

**技能按邮箱管理。** 找不到已安装的技能时，先切回安装时使用的邮箱。要更新自己导入的技能，在「我的技能 → ⋯ → 更新技能」选择新版文件，核对变化后确认。部分技能可在本机运行，另一些需要模型。使用前请查看技能详情中的处理方式和权限。

- **个性化**　在[小邮空间](docs/小邮长期养成.md)更换装扮和主题，成长进度在本机各邮箱间共享。
- **手机控制**　通过[微信或钉钉单聊](docs/phone-mail-control.md)操作电脑上的邮箱，无需开放公网端口。电脑需保持联网并运行 MailAI。微信接入仍在测试，能否连接取决于账号和通道开放情况。

## 数据与隐私

**邮件保存在本机，部分功能会联网。** 收发和同步连接邮箱服务器，域名检查、短链解析和检查更新也可能发起网络请求。

- **本机处理**　各邮箱分别保存数据库和邮件原文。「所有收件箱」提供合并视图。本地搜索、静态风险检查和「待处理」建议无需模型。
- **模型请求**　小邮问答、拟回复和 AI 报告会按需向你选择的模型服务发送相关内容。启用相应功能后，后台邮件分析、写作记忆整理和定时报告也可能发送邮件内容并产生费用。
- **附件范围**　从原信进入「问小邮」时，默认包含正文和附件。发送问题前可在材料清单排除文件。打开清单或预览不会触发这次分析。选择 PDF 原文件直传时，模型服务会收到整份 PDF。
- **可选服务**　使用大附件分享时，文件会上传到配置的存储桶。使用手机控制时，指令和返回内容会经过对应聊天平台。导入第三方技能前请核对来源、数据范围和脚本权限。
- **凭据和迁移**　应用优先使用系统凭据库保存邮箱授权码。换机前在「设置 → 数据与维护」导出[便携迁移包](docs/便携备份与跨平台迁移.md)。迁移包不含邮箱授权码和模型 API Key，需在新设备重新配置。

<details>
<summary>查看本机数据目录</summary>

- macOS 安装包使用 `~/Library/Application Support/MailAI/data/`。
- Windows 安装包使用 `%LOCALAPPDATA%\MailAI\data`。
- Linux 安装包使用 `$XDG_DATA_HOME/MailAI/data/`，未设置时为 `~/.local/share/MailAI/data/`。
- 源码运行默认使用项目根目录下的 `data/`。

如需隔离多个实例，可在启动前设置 `MAILAI_HOME`。应用会在该目录下创建 `data/`，配置文件也保存在指定目录中。

</details>

## 从源码运行

安装桌面版可跳过本节。运行本地 Web 版需要 Git 和 Python，项目 CI 使用 Python 3.13。

```bash
git clone https://github.com/langjiahui/MailAI.git
cd MailAI
```

**macOS / Linux**

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
python run.py
```

**Windows PowerShell**

```powershell
py -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe run.py
```

在浏览器打开终端显示的地址，默认为 `http://127.0.0.1:8787`。端口占用时程序会自动选择其他可用端口。建议保留本机监听地址。

<details>
<summary>可选配置 · 本地语义搜索与自部署模型</summary>

- **本地语义搜索**　将安装命令中的 `requirements.txt` 换成 [requirements-semantic.txt](requirements-semantic.txt)，在原虚拟环境中再运行一次安装命令。首次使用需要准备本地向量模型。
- **自部署模型**　在「设置 → AI 服务」选择兼容 OpenAI Chat Completions 的接口，填写实际服务地址和模型标识。图片、PDF 直传和工具调用取决于接口与模型能力。参见[模型接入说明](docs/模型厂商接入-20260908.md)和[模型用量统计](docs/模型用量统计.md)。
- **环境变量**　如需预配置，可将 [.env.example](.env.example) 复制为 `.env`，按需设置 `LLM_BASE_URL`、`LLM_MODEL` 和 `LLM_API_KEY`。不要提交包含凭据的文件、邮件数据或备份。

</details>

## 参与开发

仓库源码可能包含尚未发布的功能。编写带脚本的技能时，请先阅读[运行环境、模型要求与授权](docs/小邮技能库.md#查看兼容性和声明本地入口)。安装包支持的功能以对应版本的发布说明为准。

| 模块 | 源码入口 |
| --- | --- |
| 收发、解析与安全检测 | [启动服务](run.py) · [邮件处理](app/pipeline.py) · [账号数据](app/db/) · [安全检测](app/security/) |
| 小邮与模型 | [邮件问答](app/mail_assistant.py) · [多步查证](app/assistant_harness.py) · [技能与任务](app/agent/) · [模型客户端](app/llm/) |
| 界面与客户端 | [Web 服务](app/web/) · [前端源码](app/web/static/) · [原生组件](native/) · [Android](mobile/android/) · [iOS](mobile/ios/) |

开发环境和提交要求见[贡献指南](CONTRIBUTING.md)。修改前端脚本后运行 `python scripts/build_frontend.py` 更新打包文件，提交前运行 `python scripts/check_release.py`。浏览器测试使用模拟邮箱，按[项目 CI 流程](CONTRIBUTING.md#ci-与发布流程)选择相应分组。

[架构与运行机制](docs/开发者架构与运行机制.md) · [版本与发布规则](CONTRIBUTING.md#版本号与发布规则) · [私下报告安全漏洞](SECURITY.md) · [Apache License 2.0](LICENSE)

[latest]: https://github.com/langjiahui/MailAI/releases/latest
[history]: https://github.com/langjiahui/MailAI/releases
[mirror]: https://atomgit.com/langjiahui2011/MailAI/releases
[windows]: https://github.com/langjiahui/MailAI/releases/latest/download/MailAI-Windows-x64-Setup.exe
[mac-arm-pkg]: https://github.com/langjiahui/MailAI/releases/latest/download/MailAI-macOS-arm64.pkg
[mac-arm-dmg]: https://github.com/langjiahui/MailAI/releases/latest/download/MailAI-macOS-arm64.dmg
[mac-intel-pkg]: https://github.com/langjiahui/MailAI/releases/latest/download/MailAI-macOS-x64.pkg
[mac-intel-dmg]: https://github.com/langjiahui/MailAI/releases/latest/download/MailAI-macOS-x64.dmg
[linux]: https://github.com/langjiahui/MailAI/releases/latest/download/MailAI-Linux-x64.AppImage
[android]: https://github.com/langjiahui/MailAI/releases/download/android-v1.5.0/MailAI-Android-1.5.0.apk
[android-cn]: https://atomgit.com/langjiahui2011/MailAI/releases/download/android-v1.5.0/MailAI-Android-1.5.0.apk
