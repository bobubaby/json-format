# JSON 格式化 · JSON Studio

独立纯前端网页，在浏览器本地美化、压缩与校验 JSON，不依赖登录、后端接口或原站点，数据不会上传服务器。

- 在线使用（GitHub Pages，公开免登录）：https://bobubaby.github.io/json-format/
- 源码仓库：https://github.com/bobubaby/json-format

## 功能

- 左右双栏实时格式化，键、字符串、数字、字面量、括号分色高亮
- 大整数原样保留（如 `1876543210987654321`），`\uXXXX` 默认不转码，可手动开启解码
- 中文语法错误提示：行列定位、原文片段与箭头、修复建议，一键定位原文
- 重复键检测：JSON 路径、行号、结果整行高亮，点击告警跳转闪烁
- 美化 / 压缩、2 空格 / 4 空格 / Tab 缩进、键名排序、解码 Unicode、宽松模式（注释、尾逗号、单引号、无引号键）
- 大文件虚拟化渲染、超长单行分块、结果内查找（`Ctrl/⌘+F`）
- 填入示例、导入文件（UTF-8 / UTF-16 / GB18030）、拖拽载入、复制结果、下载 `.json`、自动保存草稿
- 整页填满视口不滚动，内部面板滚动，移动端自动上下堆叠

## 本地开发

```bash
npm install
npm run dev      # http://localhost:5200
npm run build    # 输出 dist/
npm run preview  # http://localhost:4200
```

## 部署

- GitHub Pages：推送到 `main` 分支后由 `.github/workflows/deploy-pages.yml` 自动构建并发布 `dist/`
- 构建产物为纯静态 HTML / JS / CSS，可托管到任何静态站点服务

## 相关项目

- [文本代码比对（text-code-diff）](https://github.com/bobubaby/text-code-diff) — 同样本地运行、免登录的文本与代码逐行比对工具，支持语法高亮、同步滚动与双向采用
  - 在线使用：https://bobubaby.github.io/text-code-diff/
