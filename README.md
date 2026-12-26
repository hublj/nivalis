<div align="center">

<img src="docs/public/readme/logo.png" alt="雪儿" width="108" />

# 雪儿（Xueer）

### 自己能干活、能记事、能长本事的 AI 桌面工作台

**把项目、智能体、模型、插件和工作流，装进一个长期可用的本地桌面环境。**

本地优先 · 模型自由 · 插件驱动 · Windows / macOS / Linux

<br />

[![License: LGPL v3](https://img.shields.io/badge/license-LGPL--3.0-blue)](LICENSE)

<br />

**[下载安装](https://github.com/hublj/xueer/releases)** ·
[插件开发](docs/plugin-development.md) ·
[界面预览](docs/guide/screenshots.md)

<br />

<img src="docs/public/readme/home.webp" alt="雪儿" width="94%" />

<br />

**项目留在本地 · 模型随时可换 · 工作台永远是你自己的**

</div>

---

> **雪儿是基于 [vastsa](https://github.com/vastsa) 的 [PI-Desktop](https://github.com/vastsa/PI-Desktop) 改造而来的非官方分支。**
>
> 上游采用 **LGPL-3.0** 许可，原始版权声明在 [`LICENSE`](LICENSE) 中原样保留。
> 本分支的改动记录在 [`NOTICE.md`](NOTICE.md) 和 [`OUR-CHANGES.md`](OUR-CHANGES.md)。
>
> 完整源码：https://github.com/hublj/xueer

> **当前发布线：1.11.x**

---

## 雪儿是什么

雪儿不是聊天窗口套壳，也不是 IDE 插件。它是一个装在本机、能长期陪你干活的桌面智能体工作台：

- **能动手**：读代码、改文件、跑命令、操作电脑桌面、开应用、查资料
- **能记住**：长期记忆跨会话保存，可检索、可编辑、可删除
- **能长大**：能力靠插件和技能拼装，不需要的功能一句话拔掉，不影响主体
- **听你的**：本地优先，数据放在自己电脑上，每个敏感动作都过权限确认

---

## 主要能力

| 能力 | 说明 |
| --- | --- |
| **智能体会话** | 每个项目独立会话，支持继续上次、分支、置顶、归档、搜索；长任务可排队指令、断点续跑 |
| **三种干活方式** | 直接对话执行（Agent）、先出方案再动手（Plan）、定目标让智能体自己推进（Goal） |
| **多智能体协作** | 子智能体后台并行处理探索、实现、测试、审查；也能开完整的工作会话分工协作 |
| **电脑操作** | Windows 桌面可直接看窗口、点击、输入、滚动、按组合键、打开任意应用；每一步都有光标提示和停止按钮 |
| **模型自由** | 支持 OpenAI、Anthropic 及各类兼容接口、自定义网关、本地模型；每个模型可单独配置上下文、推理强度、温度等参数 |
| **插件与技能** | 插件市场 + 本地开发插件；插件可以带面板、悬浮窗、工具、主题、MCP、后台服务，也可打包成 `.piplug` 分享 |
| **长期记忆** | 对话里自动沉淀记忆，也能让智能体主动记、改、删；面板里能看到每条记忆的命中情况 |
| **语音与朗读** | 回复可一键朗读，支持内置语音、云端或本地语音服务；也能接入实时语音对话 |
| **定时任务** | 支持周期任务和现成模板（每周清理 worktree、项目周报、每日 GitHub 动态等） |
| **图片与文件** | 聊天里图片可点开看大图、缩放翻页、复制下载；支持 `@` 引用项目文件、斜杠命令、变更审查 |

---

## 本地优先，权限在你手里

| 数据 | 默认放哪 |
| --- | --- |
| 项目、会话、设置、日志 | 本机 |
| API 密钥等凭据 | 系统钥匙串 / 本地安全存储 |
| 遥测 | 无 |
| 模型请求 | 直接发给用户自己配置的模型服务商 |

不需要注册账号，也不经过任何中转服务器；用云端模型时，只把该次请求需要的上下文直接发给对应服务商。

智能体每次要动文件、执行命令、操作电脑或调用外部能力，都会先过权限层（允许 / 询问 / 拒绝），由你决定给它多大自主权。

---

## 快速开始

1. **下载安装**：到 [Releases](https://github.com/hublj/xueer/releases) 下载对应平台安装包
2. **连接模型**：在设置里添加自己的模型服务商和密钥
3. **打开项目**：选择本地项目文件夹
4. **开始干活**：直接说要做什么

### 安装包

| 平台 | 架构 | 格式 |
| --- | --- | --- |
| Windows | x64 | 安装包（Setup）/ 便携版（Portable）/ `.zip` |
| macOS | Apple Silicon / Intel | `.dmg` / `.zip` |
| Linux | x64 / ARM64 | `.AppImage` / `.deb` / `.rpm` |

---

## 从源码运行

<details>
<summary><strong>开发环境与命令</strong></summary>

<br />

#### 环境要求

- Node.js `>=22.19`
- pnpm `>=10`
- 稳定版 Rust 工具链

#### 启动

```bash
git clone https://github.com/hublj/xueer.git
cd xueer

pnpm install
cargo build -p host-core
pnpm build:js
pnpm dev
```

#### 检查

```bash
pnpm typecheck
pnpm lint
pnpm test
```

</details>

---

## 文档

- [架构说明](docs/spec/02-architecture/01-architecture.md)
- [规格文档](docs/spec/README.md)
- [插件开发指南](docs/plugin-development.md)
- [界面预览](docs/guide/screenshots.md)
- [端到端测试计划](docs/spec/06-delivery/04-e2e-test-plan.md)
- [发布流程](docs/spec/06-delivery/06-release-runbook.md)

---

## 致谢

雪儿基于 [pi](https://github.com/badlogic/pi-mono) 生态构建（`pi-ai`、`pi-agent-core`、`pi-coding-agent`），并感谢上游作者 [vastsa](https://github.com/vastsa) 与所有为模型、工具和开源生态做出贡献的人。

---

## 许可证

雪儿采用 **GNU Lesser General Public License v3.0** 许可，详见 [LICENSE](LICENSE)。

---

<div align="center">

<img src="docs/public/readme/logo.png" alt="雪儿" width="72" />

## 雪儿 · Xueer

### 你自己的 AI 工作台。

**你的模型 · 你的智能体 · 你的插件 · 你的工作台**

<br />

**[下载安装](https://github.com/hublj/xueer/releases)** ·
[插件开发](docs/plugin-development.md)

<br /><br />

<sub>本地优先 · 模型自由 · 插件驱动</sub>

</div>