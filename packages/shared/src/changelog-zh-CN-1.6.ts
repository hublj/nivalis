import type { ChangelogEntry } from "./changelog.js";

/**
 * 当前版本线（1.6.x）的更新说明。
 *
 * 只保留当前版本线。进入下一条版本线时，再另起一份文件。
 */
export const zhCNEntries: ChangelogEntry[] = [
  {
    version: "1.6.2",
    date: "2026-11-27",
    highlights: [
      "【新·模型价格表不再硬编码】源码默认值写到 packages/shared/src/defaults/model-prices.ts，首次启动复制到 userDataDir/model-prices.json，主人随时可在设置 → 对话 → 滚到底部「模型价格」卡片里增删改。智能体也可通过 ModelPriceBookEdit 工具自己填。",
      "【修·默认价格按官方人民币价】按 DeepSeek 2026-11-18 官方价重写：Flash input=1.00 / output=4.00 / cacheRead=0.02；V4-Pro input=4.50 / output=13.50 / cacheRead=0.15。删掉原来的美元→人民币换算和官方价表没有的 cacheWrite 字段。",
      "【修·钱包条同时显示高低价】WalletBar 现在同时显示 peak 和 off-peak 两行价格，当前时段高亮。价格单位统一人民币元 / 百万 token。",
      "【新·节假日自动判断】内置国务院 2026 全年放假安排（国办发明电〔2025〕7 号），春节/国庆/清明/劳动/端午/中秋等法定节假日自动平峰，调休补班日（如 2/14 周六、9/20 周日）自动按工作日高峰算。主人请假等额外覆盖写 userDataDir/holidays-override.json。",
      "【新·Agent 工具】新增 ModelPriceBookEdit 和 HolidayOverrideEdit 两个 Agent Tool，host-core 校验格式和数值后才写入，坏数据不会碰文件。",
      "【修·界面中文化】模型价格编辑器列标题从硬编码英文改成中文（缓存未命中输入价 / 输出价 / 缓存命中输入价 / 高峰倍率），所有 UI 标签走 i18n。",
    ],
  },
];
