# 第三方依赖与素材声明

核对日期：2026-11-02。

[个人非商业使用许可](LICENSE) 仅适用于 nanen9396-ctrl 有权许可的原创内容。第三方代码、字体、模型及其版权和许可声明继续适用各自许可证，不因本仓库的个人使用限制而被重新授权。

本文件是已核对来源的索引，不是完整的依赖清单、逐文件权属审计或二进制再分发合规证明。实际分发时仍须核对最终产物包含的直接依赖、传递依赖和原生组件，保留相应版本的完整 LICENSE、版权声明、NOTICE 及其他适用材料；本表不能替代这些文件。

## 直接 npm 依赖

以 `app/package.json`、`app/pnpm-lock.yaml` 的根 importer，以及本地安装包各自的 `package.json` 为依据，本次核对共有 **24 个直接依赖：15 个运行依赖、9 个开发依赖**。所有下表版本均与本地安装版本一致；未使用 `app/package-lock.json` 作为版本依据。

“开发依赖”不表示其内容一定不会被分发，例如两个 OCR 数据包的模型会被构建脚本复制到运行时资源中。

### MIT（20 个）

| 包 | 确切版本 | 在项目中的声明 |
| --- | --- | --- |
| `@capacitor/android` | `8.5.0` | 运行依赖 |
| `@capacitor/app` | `8.1.1` | 运行依赖 |
| `@capacitor/core` | `8.5.0` | 运行依赖 |
| `@capacitor/filesystem` | `8.1.3` | 运行依赖 |
| `@capacitor/ios` | `8.5.0` | 运行依赖 |
| `@capacitor/share` | `8.0.1` | 运行依赖 |
| `@radix-ui/react-dialog` | `1.1.19` | 运行依赖 |
| `@radix-ui/react-dropdown-menu` | `2.1.20` | 运行依赖 |
| `@radix-ui/react-icons` | `1.3.2` | 运行依赖 |
| `@use-gesture/react` | `10.3.1` | 运行依赖 |
| `motion` | `12.42.2` | 运行依赖 |
| `react` | `19.2.7` | 运行依赖 |
| `react-dom` | `19.2.7` | 运行依赖 |
| `@capacitor/cli` | `8.5.0` | 开发依赖 |
| `@tesseract.js-data/chi_sim` | `1.0.0` | 开发依赖；此处仅指 npm 包装元数据，模型内容另见下文 |
| `@tesseract.js-data/eng` | `1.0.0` | 开发依赖；此处仅指 npm 包装元数据，模型内容另见下文 |
| `@types/react` | `19.2.17` | 开发依赖 |
| `@types/react-dom` | `19.2.3` | 开发依赖 |
| `@vitejs/plugin-react` | `6.0.3` | 开发依赖 |
| `vite` | `8.1.3` | 开发依赖 |

本地安装包中可找到上述包的 `LICENSE` 或 `LICENSE.md`，但两个 `@tesseract.js-data/*` 包本地未附独立 LICENSE 文件，仅在 `package.json` 声明 MIT。分发包装代码时仍需核验并补齐其完整许可和归属材料，不能把 MIT 元数据当作模型内容的唯一许可。

### Apache-2.0（3 个）

| 包 | 确切版本 | 在项目中的声明 |
| --- | --- | --- |
| `tesseract.js` | `7.0.0` | 运行依赖；本项目应用了下述 pnpm 补丁 |
| `@playwright/test` | `1.61.1` | 开发依赖 |
| `typescript` | `7.0.2` | 开发依赖 |

本地许可来源分别为 `tesseract.js/LICENSE.md`、`@playwright/test/LICENSE` 和 `typescript/LICENSE`。本地还存在 `@playwright/test/NOTICE` 与 `typescript/NOTICE.txt`；如分发涉及相应内容，应核对并保留适用的声明。

`app/patches/tesseract.js@7.0.0.patch` 修改了 worker 初始化失败的错误传递和资源释放逻辑。应用补丁不会消除上游 Apache-2.0 许可义务；分发修改版本时还应保留修改说明。使用 `app/pnpm-workspace.yaml` 与锁文件安装，以保留补丁及可重建性。

### OFL-1.1（1 个）

| 包 | 确切版本 | 在项目中的声明 |
| --- | --- | --- |
| `@fontsource/roboto` | `5.2.10` | 运行依赖；Roboto 字体 |

本地 `@fontsource/roboto/LICENSE` 含 Roboto Project Authors 的字体版权声明及 SIL Open Font License 1.1 全文。字体继续适用 OFL-1.1；实际分发的字体文件须连同适用的版权和许可材料核对。

## Gradle Wrapper

`app/android/gradlew`、`gradlew.bat` 与 `gradle/wrapper/gradle-wrapper.jar` 来自 Gradle，适用 [Apache License 2.0](LICENSES/Apache-2.0.txt)。构建时按 `gradle-wrapper.properties` 下载 Gradle 8.14.3，保留原作者标注与许可。

## OCR 资源、传递依赖和未关闭事项

详细来源及已有声明见 [OCR NOTICE](app/resources/ocr-NOTICE.md)；资源准备逻辑见 `app/scripts/prepare-ocr-assets.mjs`。

| 内容 | 已记录来源 | 当前许可记录 / 限制 |
| --- | --- | --- |
| OCR worker | `tesseract.js@7.0.0` 的 `dist/worker.min.js` | Apache-2.0；保留上游 `LICENSE.md` 与 `worker.min.js.LICENSE.txt` |
| 三种 LSTM core 构建 | 传递依赖 `tesseract.js-core@7.0.0` | 包级 Apache-2.0；不计入直接依赖清单，编译内含原生依赖的许可仍须逐项核对 |
| 中文与英文模型 | `naptha/tessdata` 的 `4.0.0_best_int`，由上述两个 `1.0.0` npm 数据包提供 | 模型上游仓库提供 Apache-2.0；包装元数据声明 MIT，二者须区分 |

OCR NOTICE 记录的模型来源提交为 `806cd9adc8c6e8abc11c782db1818c990576bebc`。构建仅将 gzip 模型解压为 `.traineddata`，不修改模型内容。已有模型来源和哈希记录不等于模型、worker 或 native core 的全部权属审查已经完成。

worker 中还包含第三方内容。例如已提取的上游声明标注 `buffer`、`regenerator-runtime`、`zlibjs` 为 MIT，`ieee754` 为 BSD-3-Clause；该提取文件不是这些依赖完整归属材料的替代品。资源脚本还复制了本地 `bmp-js`、`idb-keyval`、`is-url`、`regenerator-runtime`、`wasm-feature-detect` 和 `zlibjs` 的许可文件。不能由这些保留动作推断所有传递依赖均已审计。

编译 core 中的 Leptonica、图像编解码器及其他原生依赖，worker 全部传递依赖，以及实际 Android / iOS 产物中的其他组件，仍需根据对应版本和最终构建补齐审查。因此，目前**没有作出 OCR 二进制或整个应用再分发许可已经全部闭合的保证**；这一缺口不只适用于商业发布，也应在任何实际二进制分发前处理。

`app/public/ocr/` 是 Git 忽略的生成资源目录，源码分发应从锁定依赖和准备脚本重建它，不将其当作手工维护的源码。忽略生成目录不表示安装包可以省略 OCR 资源和完整许可材料，也不证明历史或任何既有包已满足分发义务。

## 模板、图标与品牌素材

据维护者确认，项目所用模板、设备模拟外观素材和应用图标由 AI 工具辅助生成。该来源说明不等于全部独占版权、商标权或第三方权利的保证；AI 生成内容可能不具有独占性，也不保证不存在相似输出。仅在发布者依法有权许可的范围内适用本项目的许可声明；其中可识别的第三方内容仍须遵守其自身许可。`app/AGENTS.md` 的运行时编辑边界和哈希校验是工程维护约束，不是另一份著作权许可证。

本项目不因公开源码而授予他人的商标、产品外观或品牌权利，也不保证题仓名称或图标可注册商标。用户导入的试题、照片与笔记不因被应用处理而自动成为本项目授权的内容。

## 分发范围

当前许可材料针对源码准备，不承诺提供 APK / AAB、应用商店上架、签名证书、持续更新或技术支持。若以后实际分发构建产物，发布者应先完成与该产物对应的第三方许可核验，并遵守项目许可和各上游条款；不能仅凭本文件宣称全部合规。

## 核实来源

- `app/package.json`、`app/pnpm-lock.yaml`、`app/pnpm-workspace.yaml`。
- 本地 `app/node_modules/<包名>/package.json`，以及上述已指出的 LICENSE / NOTICE 文件。
- `app/resources/ocr-NOTICE.md`、`app/scripts/prepare-ocr-assets.mjs`、`app/patches/tesseract.js@7.0.0.patch`。
- `.gitignore`、`app/.gitignore`、`app/AGENTS.md`、`docs/release/source-handoff.md`。
- [Gradle 许可](https://github.com/gradle/gradle/blob/v8.14.3/LICENSE) 和 [Apache License 2.0 全文](LICENSES/Apache-2.0.txt)。
