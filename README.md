# <img src="assets/logo-runtime.png" alt="" width="40" height="40" /> 学习通AI助手

免费的学习通网页脚本，支持章节测验、作业和课程学习。**不提供考试答题功能。**

[官网](https://xxtpilot.github.io/) · [图文安装教程](docs/学习通脚本安装教程.md) · [版本更新](https://github.com/zhu-hailin/chaoxing-ai-assistant/releases) · [反馈问题](https://github.com/zhu-hailin/chaoxing-ai-assistant/issues)

<table>
<tr>
<td align="center" width="80"><a href="https://github.com/zhu-hailin/a3-switch"><img src="assets/a3switch.png" width="48" alt="A3Switch" /></a></td>
<td><strong>在用 Trae 或 WorkBuddy？试试作者的 <a href="https://github.com/zhu-hailin/a3-switch">A3Switch</a>。</strong><br />
在 Windows 上用一个本地地址接入两家的模型，切换模型时不用换密钥。A3Switch 会将请求转发给所选服务商，还能查看剩余额度和调用记录。<br />
<a href="https://github.com/zhu-hailin/a3-switch/releases/latest">下载 Windows x64 版</a> · <a href="https://github.com/zhu-hailin/a3-switch#服务与密钥">配置指南</a></td>
</tr>
</table>

## 安装与使用

<a href="https://github.com/zhu-hailin/chaoxing-ai-assistant/raw/HEAD/%E5%AD%A6%E4%B9%A0%E9%80%9AAI%E5%8A%A9%E6%89%8B.user.js"><img src="assets/install-button.svg" alt="点击一键安装或更新学习通AI助手" width="108" /></a>

1. 安装并启用 [篡改猴（Tampermonkey）](https://www.tampermonkey.net/)，点击上方按钮安装或更新脚本，刷新学习通页面。
2. 打开「学习通AI助手 → 设置 → 模型设置」，填入自己的 API Key。图片题需选择支持图片的模型，调用费用由模型服务商收取。

**测验与作业**　点击「一键生成答案」查看逐题解析，核对预填内容后保存或提交。

**自动刷课**　在「待刷列表」开始学习视频、PPT 和章节测验。多门课程可在个人空间勾选。

<details>
<summary>如何接入 A3Switch？</summary>

1. 在 A3Switch 中配置 Trae 或 WorkBuddy，启动转接服务。
2. 在助手的「模型设置」中选择「本地 / 局域网」，填入「总览」中的地址（默认 `http://127.0.0.1:15722/v1`）和 A3Switch 访问密钥，选择模型并保存。

</details>

<details>
<summary>安装页没弹出，或看不到助手？</summary>

安装页没弹出时，将[完整脚本](学习通AI助手.user.js)复制到篡改猴编辑器并保存。已安装但看不到助手时，按下图开启用户脚本权限。

| ① 进入篡改猴管理页 | ② 开启「允许运行用户脚本」 |
| :---: | :---: |
| 浏览器扩展按钮 → 篡改猴右侧 ⋮ → 管理扩展程序 | 开启下图标出的开关，然后刷新学习通页面 |
| <img src="assets/screenshots/tampermonkey-manage-extension.png" alt="从浏览器扩展菜单进入篡改猴管理扩展程序" width="420" /> | <img src="assets/screenshots/tampermonkey-allow-user-scripts.png" alt="在篡改猴扩展管理页开启允许运行用户脚本" width="420" /> |

</details>

## 程序预览

| 课程选择 | 待刷列表 |
| :---: | :---: |
| <img src="assets/screenshots/course-selection.png" alt="课程选择与任务进度" width="420" /> | <img src="assets/screenshots/study-queue.png" alt="待刷滚轮与当前章节" width="420" /> |

[查看更多截图](https://xxtpilot.github.io/features/#程序预览)

## 使用须知

- 自动提交可能影响成绩，请遵守课程要求并核对答案。详见[使用风险说明](docs/脚本使用风险分析报告.md)。
- 完成状态以平台为准。跳过或超时的任务需补做，人脸识别和验证码需手动处理。
- API Key 和学习设置保存在篡改猴中。反馈问题时请附上版本和复现步骤，截图请遮挡个人信息和 API Key。

感谢大家的使用与反馈！欢迎按[协作规则](AGENTS.md)提交 [Pull Request](https://github.com/zhu-hailin/chaoxing-ai-assistant/pulls)，适配更多学校和题型。

本项目采用 [MIT 协议](LICENSE)，与超星、学习通及 DeepSeek 官方无隶属关系。字体解密基于 wyn665817 的「超星字体解密」脚本。

如果您觉得这个工具不错，可以请作者喝杯咖啡！☕
