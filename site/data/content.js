export const FORMULA_PRESETS = [
  {
    id: 'quadratic',
    badge: { zh: '式 (1.5) · 局部标色', en: 'Eq. (1.5) · Local Color' },
    title: { zh: '一元二次方程求根公式', en: 'Quadratic Formula & Local Highlight' },
    desc: {
      zh: '来自 30 公式演示文档第 (1.5) 式：可单独为根号内的判别式施加颜色，而不破坏原生 MathType 结构。',
      en: 'From equation (1.5) in the 30-formula demo: color the discriminant inside the radical without breaking native MTEF structure.',
    },
    controls: ['color', 'size'],
    getLatex: ({ highlight }) =>
      highlight
        ? 'x = \\frac{-b \\pm \\sqrt{\\textcolor{#cf2a30}{b^2 - 4ac}}}{2a}'
        : 'x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}',
    getMathML: ({ highlight }) => {
      const disc = highlight
        ? `<mrow class="math-highlight"><msup><mi>b</mi><mn>2</mn></msup><mo>&#x2212;</mo><mn>4</mn><mi>a</mi><mi>c</mi></mrow>`
        : `<mrow><msup><mi>b</mi><mn>2</mn></msup><mo>&#x2212;</mo><mn>4</mn><mi>a</mi><mi>c</mi></mrow>`;
      return `<math display="block" xmlns="http://www.w3.org/1998/Math/MathML">
        <mi>x</mi><mo>=</mo>
        <mfrac>
          <mrow><mo>&#x2212;</mo><mi>b</mi><mo>&#x00B1;</mo><msqrt>${disc}</msqrt></mrow>
          <mrow><mn>2</mn><mi>a</mi></mrow>
        </mfrac>
      </math>`;
    },
    mtefMeta: {
      zh: 'Equation.DSMT4 · 11 点楔形根号轮廓 · COLOR_DEF 局部着红',
      en: 'Equation.DSMT4 · 11-pt wedge radical · COLOR_DEF local accent',
    },
    cliTemplate: (latex) => `equationlab render --preset mathtype --latex '${latex}' --out eq-1-5.svg`,
  },
  {
    id: 'matrix',
    badge: { zh: 'v0.9.5 · 虚线矩阵', en: 'v0.9.5 · Dashed Matrix' },
    title: { zh: '增广矩阵与虚线分隔线', en: 'Augmented Matrix & Dashed Partition' },
    desc: {
      zh: 'v0.9.5 扩展支持原生 \\mtpartition 虚线/点线矩阵分隔线，配合 ⇧⌘M 快捷矩阵与伸缩方括号。',
      en: 'v0.9.5 adds native \\mtpartition dashed/dotted matrix partitions alongside ⇧⌘M matrix insertion and stretchy brackets.',
    },
    controls: ['size'],
    getLatex: () =>
      '\\mathbf{A} = \\left[\\begin{array}{cc:c} a_{11} & a_{12} & b_1 \\\\ a_{21} & a_{22} & b_2 \\end{array}\\right]',
    getMathML: () => `<math display="block" xmlns="http://www.w3.org/1998/Math/MathML">
      <mi mathvariant="bold">A</mi><mo>=</mo>
      <mrow>
        <mo fence="true" stretchy="true">[</mo>
        <mtable class="math-partition-table" columnspacing="0.9em" rowspacing="0.45em">
          <mtr>
            <mtd><msub><mi>a</mi><mn>11</mn></msub></mtd>
            <mtd><msub><mi>a</mi><mn>12</mn></msub></mtd>
            <mtd class="math-dashed-left"><msub><mi>b</mi><mn>1</mn></msub></mtd>
          </mtr>
          <mtr>
            <mtd><msub><mi>a</mi><mn>21</mn></msub></mtd>
            <mtd><msub><mi>a</mi><mn>22</mn></msub></mtd>
            <mtd class="math-dashed-left"><msub><mi>b</mi><mn>2</mn></msub></mtd>
          </mtr>
        </mtable>
        <mo fence="true" stretchy="true">]</mo>
      </mrow>
    </math>`,
    mtefMeta: {
      zh: 'Equation.DSMT4 · 向量-矩阵粗体槽位 · \\mtpartition 虚线列分隔',
      en: 'Equation.DSMT4 · Vector-Matrix bold slot · \\mtpartition dashed rule',
    },
    cliTemplate: (latex) => `equationlab render --preset mathtype --latex '${latex}' --out matrix.pdf`,
  },
  {
    id: 'integral',
    badge: { zh: '积分 · 上下限切换', en: 'Integral · Limits Toggle' },
    title: { zh: '高斯积分与上下限位置控制', en: 'Gaussian Integral & Limits Placement' },
    desc: {
      zh: '在画布中点击积分符号即可把上下限切换为「上下」或「右侧」，随公式一起保存回 Word。',
      en: 'Click an integral in the canvas to switch limits between Above/Below and Right Side—saved natively to Word.',
    },
    controls: ['limits', 'size'],
    getLatex: ({ limitsAbove }) =>
      limitsAbove
        ? '\\int\\limits_{-\\infty}^{\\infty} e^{-x^2}\\,\\mathrm{d}x = \\sqrt{\\pi}'
        : '\\int_{-\\infty}^{\\infty} e^{-x^2}\\,\\mathrm{d}x = \\sqrt{\\pi}',
    getMathML: ({ limitsAbove }) => {
      const integralOp = limitsAbove
        ? `<munderover><mo largeop="true" movablelimits="false">&#x222B;</mo><mrow><mo>&#x2212;</mo><mo>&#x221E;</mo></mrow><mo>&#x221E;</mo></munderover>`
        : `<msubsup><mo largeop="true" movablelimits="false">&#x222B;</mo><mrow><mo>&#x2212;</mo><mo>&#x221E;</mo></mrow><mo>&#x221E;</mo></msubsup>`;
      return `<math display="block" xmlns="http://www.w3.org/1998/Math/MathML">
        ${integralOp}
        <msup><mi>e</mi><mrow><mo>&#x2212;</mo><msup><mi>x</mi><mn>2</mn></msup></mrow></msup>
        <mspace width="0.18em" />
        <mi mathvariant="normal">d</mi><mi>x</mi>
        <mo>=</mo>
        <msqrt><mi>&#x03C0;</mi></msqrt>
      </math>`;
    },
    mtefMeta: {
      zh: 'Equation.DSMT4 · 局部正体 \\mathrm{d} · 可切上下限位置',
      en: 'Equation.DSMT4 · Local upright \\mathrm{d} · Toggleable limits',
    },
    cliTemplate: (latex) => `equationlab render --preset mathtype --latex '${latex}' --out gaussian.eps`,
  },
  {
    id: 'pde',
    badge: { zh: '多行 aligned · 偏微分', en: 'Multiline Aligned · PDE' },
    title: { zh: '不可压缩 Navier–Stokes 方程', en: 'Incompressible Navier–Stokes PDE' },
    desc: {
      zh: '多行 aligned 环境在等号列严格垂直对齐，支持向量粗体与希腊字母，保存时所有行整体写回 Word。',
      en: 'Aligned multiline equations keep equals signs vertically aligned with bold vectors and Greek symbols, saved back to Word as one object.',
    },
    controls: ['size'],
    getLatex: () =>
      '\\begin{aligned} \\rho\\left(\\frac{\\partial \\mathbf{u}}{\\partial t} + (\\mathbf{u}\\cdot\\nabla)\\mathbf{u}\\right) &= -\\nabla p + \\mu\\nabla^2 \\mathbf{u} + \\mathbf{f} \\\\ \\nabla \\cdot \\mathbf{u} &= 0 \\end{aligned}',
    getMathML: () => `<math display="block" xmlns="http://www.w3.org/1998/Math/MathML">
      <mtable columnalign="right left" columnspacing="0.28em" rowspacing="0.55em">
        <mtr>
          <mtd>
            <mi>&#x03C1;</mi>
            <mrow>
              <mo fence="true" stretchy="true">(</mo>
              <mfrac>
                <mrow><mo>&#x2202;</mo><mi mathvariant="bold">u</mi></mrow>
                <mrow><mo>&#x2202;</mo><mi>t</mi></mrow>
              </mfrac>
              <mo>+</mo>
              <mo>(</mo><mi mathvariant="bold">u</mi><mo>&#x22C5;</mo><mo>&#x2207;</mo><mo>)</mo><mi mathvariant="bold">u</mi>
              <mo fence="true" stretchy="true">)</mo>
            </mrow>
          </mtd>
          <mtd>
            <mo>=</mo>
            <mo>&#x2212;</mo><mo>&#x2207;</mo><mi>p</mi>
            <mo>+</mo><mi>&#x03BC;</mi><msup><mo>&#x2207;</mo><mn>2</mn></msup><mi mathvariant="bold">u</mi>
            <mo>+</mo><mi mathvariant="bold">f</mi>
          </mtd>
        </mtr>
        <mtr>
          <mtd>
            <mo>&#x2207;</mo><mo>&#x22C5;</mo><mi mathvariant="bold">u</mi>
          </mtd>
          <mtd>
            <mo>=</mo><mn>0</mn>
          </mtd>
        </mtr>
      </mtable>
    </math>`,
    mtefMeta: {
      zh: 'Equation.DSMT4 · 多行 aligned 对齐 · 跨字体斜体避让',
      en: 'Equation.DSMT4 · Multiline aligned · Cross-font italic clearance',
    },
    cliTemplate: (latex) => `equationlab render --preset mathtype --latex '${latex}' --out navier-stokes.png --dpi 600`,
  },
  {
    id: 'numbering',
    badge: { zh: '编号与交叉引用', en: 'Numbering & Cross-Ref' },
    title: { zh: '章节公式编号与 Word REF 引用', en: 'Chapter Numbering & Word REF Links' },
    desc: {
      zh: '使用 #C（章）、#S（节）、#E（序号）自定义编号格式，增删公式后点「更新编号」同步重算旧版 MathType 与新编号。',
      en: 'Customize formats using #C (chapter), #S (section), and #E (sequence). Update Numbers recalculates both legacy MathType and new REF fields.',
    },
    controls: ['numfmt', 'size'],
    getLatex: () =>
      'E = \\sqrt{(mc^2)^2 + (pc)^2}',
    getMathML: () => `<math display="block" xmlns="http://www.w3.org/1998/Math/MathML">
      <mi>E</mi><mo>=</mo>
      <msqrt>
        <msup><mrow><mo>(</mo><mi>m</mi><msup><mi>c</mi><mn>2</mn></msup><mo>)</mo></mrow><mn>2</mn></msup>
        <mo>+</mo>
        <msup><mrow><mo>(</mo><mi>p</mi><mi>c</mi><mo>)</mo></mrow><mn>2</mn></msup>
      </msqrt>
    </math>`,
    mtefMeta: {
      zh: 'Word 域联动 · MTEqn / MTChap / MTSec / REF 自动重算',
      en: 'Word fields · MTEqn / MTChap / MTSec / REF auto-sync',
    },
    cliTemplate: () => `equationlab inspect paper.docx --summary`,
  },
  {
    id: 'benchmark',
    badge: { zh: '0.20 pt 实测样本', en: '0.20 pt Verified Sample' },
    title: { zh: '双曲正切复合导数（实拍第 6 项）', en: 'Compound Tanh Derivative (Sample #6)' },
    desc: {
      zh: '对应上方 300 DPI 同文档实拍第 6 行：包含正体函数名 tanh、导数撇号、伸缩圆括号与多层指数分式。',
      en: 'Matches row 6 in the 300 DPI comparison above: upright tanh function, prime accent, stretchy parentheses, and nested exponential fraction.',
    },
    controls: ['size'],
    getLatex: () =>
      "\\tanh'(x) = 1 - \\left(\\frac{2}{1 + e^{-2x}}\\right)^2",
    getMathML: () => `<math display="block" xmlns="http://www.w3.org/1998/Math/MathML">
      <msup><mi mathvariant="normal">tanh</mi><mo>&#x2032;</mo></msup>
      <mo>(</mo><mi>x</mi><mo>)</mo>
      <mo>=</mo><mn>1</mn><mo>&#x2212;</mo>
      <msup>
        <mrow>
          <mo fence="true" stretchy="true">(</mo>
          <mfrac>
            <mn>2</mn>
            <mrow><mn>1</mn><mo>+</mo><msup><mi>e</mi><mrow><mo>&#x2212;</mo><mn>2</mn><mi>x</mi></mrow></msup></mrow>
          </mfrac>
          <mo fence="true" stretchy="true">)</mo>
        </mrow>
        <mn>2</mn>
      </msup>
    </math>`,
    mtefMeta: {
      zh: '实测误差 ≤ 0.20 pt · embPRIME 撇号 + 伸缩围栏对齐',
      en: 'Verified ≤ 0.20 pt delta · embPRIME + stretchy fence metrics',
    },
    cliTemplate: (latex) => `equationlab render --preset mathtype --latex "${latex}" --out tanh-deriv.svg`,
  },
];

export const NUMBER_FORMATS = [
  { id: 'ce', template: '(#C.#E)', preview: '(2.5)', refZh: '见式 (2.5)', refEn: 'see Eq. (2.5)' },
  { id: 'cse', template: '(#C.#S.#E)', preview: '(2.1.5)', refZh: '见式 (2.1.5)', refEn: 'see Eq. (2.1.5)' },
  { id: 'bracket', template: '[#C-#E]', preview: '[2-5]', refZh: '见式 [2-5]', refEn: 'see Eq. [2-5]' },
  { id: 'simple', template: '(#E)', preview: '(5)', refZh: '见式 (5)', refEn: 'see Eq. (5)' },
];

export const SHORTCUTS = [
  { keys: ['⌘F', '⌃F'], category: 'struct', zh: '上下分式', en: 'Stacked fraction', preview: 'a/b' },
  { keys: ['⌘/'], category: 'struct', zh: '斜分式', en: 'Slash fraction', preview: 'a⁄b' },
  { keys: ['⌘R', '⌃R'], category: 'struct', zh: '平方根', en: 'Square root', preview: '√x' },
  { keys: ['⌃⌥R'], category: 'struct', zh: 'n 次根', en: 'nth root', preview: 'ⁿ√x' },
  { keys: ['⌘L'], category: 'struct', zh: '下标', en: 'Subscript', preview: 'xᵢ' },
  { keys: ['⌘E', '⌃H'], category: 'struct', zh: '上标', en: 'Superscript', preview: 'x²' },
  { keys: ['⌘J'], category: 'struct', zh: '同时上下标', en: 'Sub + Superscript', preview: 'xᵢ²' },
  { keys: ['⌃I', '⇧⌘I'], category: 'struct', zh: '积分模板', en: 'Integral', preview: '∫' },
  { keys: ['⇧⌘M'], category: 'struct', zh: '插入矩阵（上限 31 列）', en: 'Matrix (31-col guard)', preview: '[a b]' },
  { keys: ['⌘(', '⌘[', '⌘{'], category: 'struct', zh: '伸缩圆/方/花括号', en: 'Stretchy fences', preview: '( )' },
  { keys: ['⌃G'], category: 'greek', zh: '单次希腊字母前缀（Esc 或 3 秒退出）', en: 'One-shot Greek prefix (Esc / 3 s)', preview: 'α β γ' },
  { keys: ['⌥⌘R'], category: 'greek', zh: '正体（选区或空光标）', en: 'Upright style', preview: 'dx' },
  { keys: ['⌘B'], category: 'greek', zh: '粗体（选区或空光标）', en: 'Bold style', preview: 'A' },
  { keys: ['⌘I'], category: 'greek', zh: '斜体（选区或空光标）', en: 'Italic style', preview: 'x' },
  { keys: ['⇧⌘B'], category: 'greek', zh: '粗斜体（选区或空光标）', en: 'Bold-Italic style', preview: 'ω' },
  { keys: ['⌥⌘E'], category: 'view', zh: '导出 6 格式公式图像', en: 'Export 6-format image', preview: 'SVG' },
  { keys: ['⌘K'], category: 'view', zh: '命令检索面板', en: 'Command search', preview: 'Search' },
  { keys: ['⌘+', '⌘-', '⌘0'], category: 'view', zh: '放大 / 缩小 / 还原画布', en: 'Zoom in / out / reset', preview: '200%' },
];

export const CLI_SNIPPETS = {
  desktop: {
    zh: `# 1. 核对运行时与渲染引擎状态
equationlab doctor

# 2. 检查论文中的公式、编号、交叉引用与 OMML 数量
equationlab inspect paper.docx --summary

# 3. 预检：统一套用 MathType 12 pt 预设并开启行内紧凑防撑行（不改原文件）
equationlab format paper.docx --preset mathtype --compact-inline --dry-run

# 4. 核对预检报告后另存新副本
equationlab format paper.docx --preset mathtype --compact-inline --out paper-mt.docx`,
    en: `# 1. Verify runtime and renderer readiness
equationlab doctor

# 2. Inspect equations, numbering, cross-references, and OMML counts
equationlab inspect paper.docx --summary

# 3. Dry-run: apply MathType 12 pt preset + compact inline boxes safely
equationlab format paper.docx --preset mathtype --compact-inline --dry-run

# 4. Save the formatted result as a new Word copy
equationlab format paper.docx --preset mathtype --compact-inline --out paper-mt.docx`,
  },
  standalone: {
    zh: `# Apple Silicon Mac 独立无头包（需 Node.js 20+，无需安装桌面 App）
mkdir -p ~/.local/share/equationlab-0.9.7
curl -fsSL https://github.com/Ne1ther/EquationLab/releases/download/v0.9.7/equation-lab-headless-0.9.7-darwin-arm64.tar.gz \\
  | tar -xz --strip-components=1 -C ~/.local/share/equationlab-0.9.7
export PATH="$HOME/.local/share/equationlab-0.9.7/bin:$PATH"

equationlab doctor
equationlab validate --latex 'x^2 + y^2 = r^2'`,
    en: `# Standalone macOS Apple Silicon headless archive (requires Node.js 20+)
mkdir -p ~/.local/share/equationlab-0.9.7
curl -fsSL https://github.com/Ne1ther/EquationLab/releases/download/v0.9.7/equation-lab-headless-0.9.7-darwin-arm64.tar.gz \\
  | tar -xz --strip-components=1 -C ~/.local/share/equationlab-0.9.7
export PATH="$HOME/.local/share/equationlab-0.9.7/bin:$PATH"

equationlab doctor
equationlab validate --latex 'x^2 + y^2 = r^2'`,
  },
  mcpJson: {
    zh: `{
  "mcpServers": {
    "equation-lab": {
      "command": "/Users/yourname/.local/bin/equationlab",
      "args": ["mcp"]
    }
  }
}`,
    en: `{
  "mcpServers": {
    "equation-lab": {
      "command": "/Users/yourname/.local/bin/equationlab",
      "args": ["mcp"]
    }
  }
}`,
  },
  mcpToml: {
    zh: `[mcp_servers.equation-lab]
command = "/Users/yourname/.local/bin/equationlab"
args = ["mcp"]`,
    en: `[mcp_servers.equation-lab]
command = "/Users/yourname/.local/bin/equationlab"
args = ["mcp"]`,
  },
  fonts: {
    zh: `# 查看本地自备字体识别状态（不写入 macOS 系统字体册）
equationlab fonts status

# 导入本人有授权的 Windows Symbol / MT Extra / Euclid 字体
equationlab fonts import "/path/to/symbol.ttf" "/path/to/MathType Fonts"

# 单次渲染强制走纯开源字体（不改动已保存开关）
equationlab render --no-user-fonts --latex '\\int_0^1 x^2\\,dx' --out fallback.svg`,
    en: `# Check process-isolated local font status (Font Book stays untouched)
equationlab fonts status

# Import your licensed Windows Symbol / MT Extra / Euclid font files
equationlab fonts import "/path/to/symbol.ttf" "/path/to/MathType Fonts"

# Force open-source fonts for a single render without changing saved settings
equationlab render --no-user-fonts --latex '\\int_0^1 x^2\\,dx' --out fallback.svg`,
  },
};

export const AI_CLIENTS = [
  {
    name: 'Codex',
    setup: { zh: '默认读取共享目录 ~/.agents/skills/equation-lab', en: 'Reads shared folder ~/.agents/skills/equation-lab by default' },
    invoke: { zh: '会话中输入 $equation-lab', en: 'Use $equation-lab in a session' },
  },
  {
    name: 'DeepSeek Harness (DSH)',
    setup: { zh: '默认配置读取共享目录', en: 'Reads shared folder with default profile' },
    invoke: { zh: '输入 /equation-lab 或按名称调用', en: 'Use /equation-lab or invoke by name' },
  },
  {
    name: 'Claude Code',
    setup: { zh: '在接入中心点击 Claude Code 卡片自动链接', en: 'Click Claude Code card in Integration Hub to link' },
    invoke: { zh: '新会话中使用 /equation-lab', en: 'Use /equation-lab in a new session' },
  },
  {
    name: 'Antigravity',
    setup: { zh: '在接入中心点击 Antigravity 卡片自动链接', en: 'Click Antigravity card in Integration Hub to link' },
    invoke: { zh: '新开会话，或在 agy 中执行 /skills reload', en: 'Open a new session or run /skills reload in agy' },
  },
  {
    name: 'WorkBuddy',
    setup: { zh: '在接入中心点击 WorkBuddy 卡片自动链接', en: 'Click WorkBuddy card in Integration Hub to link' },
    invoke: { zh: '新会话中输入 /equation-lab 或提及 Skill', en: 'Use /equation-lab or mention equation-lab Skill' },
  },
  {
    name: 'Other stdio MCP',
    setup: { zh: '点击「其他客户端」导出独立 Skill 或复制 stdio 配置', en: 'Export standalone Skill folder or copy stdio MCP config' },
    invoke: { zh: '重连后调用 equationlab_doctor 检查连接', en: 'Reconnect and call equationlab_doctor' },
  },
];

export const TROUBLESHOOT_NODES = [
  {
    id: 'gatekeeper',
    symptom: { zh: '首次打开提示“无法验证开发者”', en: 'macOS says "Cannot verify developer"' },
    tag: { zh: '签名与放行', en: 'Gatekeeper' },
    steps: {
      zh: [
        '确认安装包下载自官方 GitHub Releases（Ne1ther/EquationLab）。',
        '打开终端，对照同版本 SHA256SUMS.txt 核对 Equation-Lab-0.9.7.pkg 的 SHA-256 校验和。',
        '若双击被 macOS 拦截，前往「系统设置 → 隐私与安全性」底部点击「仍要打开」放行安装包或 App。',
      ],
      en: [
        'Verify that the package came directly from official GitHub Releases (Ne1ther/EquationLab).',
        'Compare the SHA-256 checksum of Equation-Lab-0.9.7.pkg against SHA256SUMS.txt from the same release.',
        'If blocked on first launch, open System Settings → Privacy & Security and click Open Anyway.',
      ],
    },
    boundary: {
      zh: 'App 采用 ad-hoc 签名、未经 Apple 公证，这是开源项目未购买商业签名证书的正常现象；请勿从第三方镜像下载。',
      en: 'The app uses ad-hoc signing without Apple notarization. Always download from official GitHub Releases and verify checksums.',
    },
  },
  {
    id: 'missing-ribbon',
    symptom: { zh: 'Word 顶部没有出现 Equation Lab 功能区', en: 'Equation Lab ribbon is missing in Word' },
    tag: { zh: 'Word 插件', en: 'Word Ribbon' },
    steps: {
      zh: [
        '保存文档并完全退出 Word（⌘Q，确认程序坞不再运行）。',
        '打开 Equation Lab，进入右上角「Office 插件」面板，按窗口提示授予 Office 文件夹访问权限。',
        '点击「安装 / 更新 Word 插件」（若曾移动过 Word 或自定义过启动目录，再执行一次修复）。',
        '重新打开 Word，新建或打开文档，检查顶部是否出现 Equation Lab 功能区。',
      ],
      en: [
        'Save your documents and quit Word completely (⌘Q).',
        'Open Equation Lab → Office Plugins in the top-right toolbar and grant Office folder access if prompted.',
        'Click Install / Update Word plugin (re-run repair if Word or its Startup folder moved).',
        'Reopen Word and verify that the Equation Lab tab appears in the ribbon.',
      ],
    },
    boundary: {
      zh: '需要桌面版 Word for Mac（网页版或 iPad 版不支持本地加载项）。面板可自动检测实际 Startup 目录。',
      en: 'Requires desktop Word for Mac. The panel automatically detects Word and its active Startup folder.',
    },
  },
  {
    id: 'native-disconnected',
    symptom: { zh: '看得到功能区，但提示 Word native component is not connected.', en: 'Ribbon appears, but "Word native component is not connected."' },
    tag: { zh: '原生组件连接', en: 'Native Bridge' },
    steps: {
      zh: [
        '先保存文档并完全退出 Word。',
        '打开 Equation Lab →「Office 插件」面板，点击「安装 / 更新 Word 插件」让功能区模板与本机原生组件版本对齐。',
        '重新打开 Word，点面板里的「检查连接」确认状态。',
        '若仍失败，点击「复制连接诊断」，附带 App 版本、Word 版本和 Mac 芯片型号提交 Issue。',
      ],
      en: [
        'Save your documents and quit Word completely.',
        'Open Equation Lab → Office Plugins and run Install / Update Word plugin to align the native helper with the app.',
        'Reopen Word and click Check connection in the Office Plugins panel.',
        'If it still fails, click Copy connection diagnostics and attach it with app/Word versions and Mac chip in an Issue.',
      ],
    },
    boundary: {
      zh: '这条提示说明功能区宏已执行，但原生组件未加载成功；30 公式示例是普通 DOCX，不含插件代码，无需重新生成示例文档。',
      en: 'This means the ribbon macro ran while the local native helper failed to register. The 30-equation sample is a plain DOCX and does not need regenerating.',
    },
  },
  {
    id: 'double-click-context',
    symptom: { zh: '双击旧公式报错，或编辑器打开但未置前', en: 'Double-click fails to confirm context or editor stays behind' },
    tag: { zh: '双击编辑', en: 'Edit Flow' },
    steps: {
      zh: [
        '先在「Equation Lab → 关于」核对当前是否为最新 v0.9.7（build 134）。',
        '区分三类现象：功能区未加载 / 无法确认文档上下文 / 编辑器已打开但窗口在后方。',
        '若是「无法确认文档上下文」，先将 Word 文档保存到本地磁盘并重新点击左侧公式列表上方的「刷新」。',
        '在「Office 插件 → 检查连接」核验本地桥接状态；无需反复卸载重装。',
      ],
      en: [
        'Check Equation Lab → About to make sure you are running v0.9.7 (build 134).',
        'Separate three distinct cases: missing ribbon, unconfirmed document context, or editor opened behind Word.',
        'For unconfirmed context, save the Word document locally and click Refresh above the sidebar equation list.',
        'Run Office Plugins → Check connection rather than repeatedly reinstalling.',
      ],
    },
    boundary: {
      zh: '保留原始报错文字即可，切勿把私人论文原件上传到公开 Issue。',
      en: 'Keep the exact error wording when reporting; never upload private manuscripts to public GitHub Issues.',
    },
  },
  {
    id: 'installer-112',
    symptom: { zh: '安装包报 PKInstallErrorDomain 112 或权限错误', en: 'Installer fails with PKInstallErrorDomain 112' },
    tag: { zh: '安装排错', en: 'Installer' },
    steps: {
      zh: [
        '确认 Word、PowerPoint 与 Equation Lab 均已完全退出后重新双击安装包。',
        '自 0.6.12 起，遇到 Office 目录权限拦截时安装器会先装好 App 并保留原有 Word 组件，再由你在 App 内授权完成插件安装。',
        '若仍失败，在安装器菜单选「窗口 → 安装器日志 → 显示所有日志」保存日志并在 GitHub Issue 附上。',
      ],
      en: [
        'Make sure Word, PowerPoint, and Equation Lab are completely quit, then re-run the PKG.',
        'Since 0.6.12, denied Office-folder access lets the app finish installing first so you can grant folder consent inside the app.',
        'If it still fails, save Installer → Window → Installer Log → Show All Logs and attach it to a GitHub Issue.',
      ],
    },
    boundary: {
      zh: '历史反馈 #3 证实该错误源自系统 Office 目录访问权限，而非 M2 芯片或 WPS 冲突。',
      en: 'Tracked in Issue #3: caused by macOS Office-folder permissions rather than Apple Silicon chip incompatibility.',
    },
  },
  {
    id: 'powerpoint',
    symptom: { zh: '想在 PowerPoint for Mac 中使用，或排查插件冲突', en: 'Setting up or removing the optional PowerPoint add-in' },
    tag: { zh: 'PowerPoint 可选', en: 'PowerPoint' },
    steps: {
      zh: [
        '正式安装包默认不安装 PowerPoint 插件。请先保存并完全退出 PowerPoint。',
        '打开 Equation Lab 右上角「Office 插件」面板，阅读 PowerPoint 卡片权限与风险说明后点击「安装 / 更新 PowerPoint 插件…」。',
        '按需授权一次管理员密码写入 EquationLab.reg（用于顶栏新建公式；取消授权仍可双击编辑已有公式）。',
        '不需要或与其他插件冲突时，在同一面板点击「移除…」即可同步清理用户组件与注册表文件。',
      ],
      en: [
        'The main installer does not install the PowerPoint add-in by default. Save and quit PowerPoint first.',
        'Open Equation Lab → Office Plugins, review the permissions notice on the PowerPoint card, and click Install / Update PowerPoint add-in….',
        'Grant the one-time admin prompt to write EquationLab.reg for ribbon insertion (cancelling still leaves double-click editing working).',
        'Use Remove… in the same panel anytime to clean both user files and EquationLab.reg.',
      ],
    },
    boundary: {
      zh: 'PowerPoint 插件注册 Equation.DSMT4 类标识，若本机同时安装了 MathType 或 MathCapture 的 PowerPoint 插件可能冲突；仅用 Word 无需开启。',
      en: 'Registers the Equation.DSMT4 class and may conflict with MathType or MathCapture PowerPoint add-ins. Skip it if you only use Word.',
    },
  },
];

export const RELEASES = [
  {
    version: '0.9.7',
    build: 'build 134',
    tag: 'v0.9.7',
    latest: true,
    categories: ['perf', 'workflow'],
    headline: {
      zh: '全链路流畅度、⌘S 连续更新/写回撤回与 5K 高刷屏 GPU 合成瘦身',
      en: 'End-to-end smoothness, ⌘S live updates/undo & 5K high-refresh GPU slimming',
    },
    highlights: {
      zh: [
        '原位增量刷新与后台提交：2,000 行单行变动跨桥 16.99 MB → 519 B（-75.8%）、主线程提交 -99.8%、首次跨行预览 -98.1%',
        '写回体验四项升级：预览即预编译热缓存（提交 P50 -47.5%）、写回保留撤销栈与 20 步原字节「撤销上次更新」、⌘S 连续更新不踢出会话、可选停手自动同步',
        '前台 GPU / WindowServer 合成瘦身：恢复 WKWebView 不透明合成、移除 5 处冗余实时毛玻璃与 8 处离屏阴影、清掉光标与拖选计时器泄漏',
        '克制原生动效：侧栏骨架与 180 ms 淡入、预览交叉淡入、写回阶段进度细线，全部适配「减少动态效果」',
      ],
      en: [
        'In-place incremental refresh & off-main-thread commits: 2,000-row delta 16.99 MB → 519 B (-75.8%), main-thread commit -99.8%, first cross-row preview -98.1%',
        'Four writeback upgrades: preview-to-save warm cache (-47.5% P50), 20-step raw-byte Undo Last Update, ⌘S keep-editing live updates, and opt-in auto-sync',
        'Foreground GPU & WindowServer slimming: opaque WKWebView compositing, 5 fewer live backdrop blurs, 8 fewer offscreen shadows, and fixed WebKit timer/caret leaks',
        'Restrained native motion: sidebar skeletons, 180 ms thumbnail/preview crossfades, and writeback stage lines respecting Reduce Motion',
      ],
    },
    pluginNote: { zh: '未改动 Word / PPT 原生组件，无需重装插件', en: 'Word / PPT native plugins unchanged' },
  },
  {
    version: '0.9.6',
    build: 'build 133',
    tag: 'v0.9.6',
    latest: false,
    categories: ['workflow', 'perf', 'parity'],
    headline: {
      zh: 'OMML ↔ MathType 双向批转、TeX/MD 整稿迁移、本地优先 OCR 与并行渲染提速',
      en: 'Bidirectional OMML ↔ MathType conversion, TeX/MD migration, opt-in local OCR & parallel rendering',
    },
    highlights: {
      zh: [
        'Word 原生 OMML ↔ MathType OLE 双向批量转换：覆盖桌面文档工具、CLI（convert-omml）与 MCP，保留正文、编号域与书签',
        'TeX / Markdown ↔ MathType DOCX 整稿迁移：CLI（migrate-tex / export-tex）与 MCP 支持行内/独立公式与交叉引用互转',
        '本地优先公式截图 OCR（可选开启，默认不联网）：支持本机 CLI 与兼容接口，桌面端可直接粘贴/拖入截图并自动校验',
        '大文档 4 线程受控并行渲染与未改媒体透传：综合提速 1.95×（18 MiB 大图局改 3.57×、重复预览 155×、全 part SHA-256 100% 一致）',
      ],
      en: [
        'Bidirectional Word OMML ↔ MathType OLE batch conversion across Document Tools, CLI (convert-omml), and MCP',
        'Whole-manuscript TeX/Markdown ↔ MathType DOCX migration (migrate-tex / export-tex) with cross-references',
        'Opt-in local-first formula screenshot OCR (disabled by default) across desktop editor, CLI, MCP, and local API',
        'Bounded 4-worker rendering for ≥120 equations and untouched-media passthrough: 1.95× overall speedup (3.57× media-heavy partial edits, 155× repeated previews)',
      ],
    },
    pluginNote: { zh: '未改动 Word / PPT 原生组件，无需重装插件', en: 'Word / PPT native plugins unchanged' },
  },
  {
    version: '0.9.5',
    build: 'build 132',
    tag: 'v0.9.5',
    latest: false,
    categories: ['perf', 'workflow', 'parity'],
    headline: {
      zh: '稳定性全面加固、并发大幅提速与 MathType 经典快捷键补齐',
      en: '30+ reliability fixes, major concurrency speedups & classic MathType shortcuts',
    },
    highlights: {
      zh: [
        '交互车道预留：32 路并发前台校验延迟由 180.74 ms 降至 18.89 ms（-89.5%）',
        '300 公式批量处理实测：缩略图复扫 -99.9%、批量排版 -50.2%、编号预检+应用 -38.5%',
        '补齐 ⌘F / ⌘/ / ⌘R / ⌃⌥R / ⌘L / ⌘E / ⌘J / ⇧⌘M / ⌘( 与 ⌃G 希腊字母前缀及粘贴 LaTeX 自动规整',
        '新增微调（nudge）公式矢量渲染与字节安全替换字符、CMYK 颜色、虚线矩阵分隔线与 OMML 计数',
      ],
      en: [
        'Reserved interactive lane cuts 32-way foreground validation latency from 180.74 ms to 18.89 ms (-89.5%)',
        '300-equation benchmarks: thumbnail rescan -99.9%, batch format apply -50.2%, numbering -38.5%',
        'Adds classic MathType shortcuts (⌘F, ⌘R, ⌘L, ⌘E, ⌘J, ⇧⌘M, ⌃G Greek prefix) and LaTeX paste normalization',
        'Adds byte-safe editing for nudged formulas, CMYK colors, dashed matrix partitions, and OMML counts',
      ],
    },
    pluginNote: { zh: '未改动 Word / PPT 原生组件，无需重装插件', en: 'Word / PPT native plugins unchanged' },
  },
  {
    version: '0.9.4',
    build: 'build 131',
    tag: 'v0.9.4',
    categories: ['parity'],
    headline: {
      zh: 'MathType 原版匹配全量预设、11 点楔形根号与进程隔离自备字体',
      en: 'MathType 7.8 Match preset, 11-pt wedge radical & process-isolated local fonts',
    },
    highlights: {
      zh: [
        '内置「MathType 原版匹配（Times+Symbol 12）」一键对齐 11 类字体、5 项字号与 30 项间距',
        '对照真实 Windows MathType 7.8 WMF 校准 11 点楔形根号与围栏：6 类样本误差 ≤ 0.20 pt，112 条论文公式 100% ≤ 2.2 pt',
        '新增进程隔离「本地自备字体」面板与热重载，绝不写入 macOS 系统字体册，同步开放 equationlab fonts 命令',
      ],
      en: [
        'Built-in MathType 7.8 Match preset aligns all 11 style fonts, 5 sizes, and 30 spacing rules in one click',
        'WMF-calibrated 11-pt wedge radical & fences: 6/6 fresh Windows samples within 0.20 pt; 112/112 thesis formulas within 2.2 pt',
        'Process-isolated Local Fonts manager with live hot reload and equationlab fonts CLI—zero Font Book pollution',
      ],
    },
    pluginNote: { zh: '未改动 Word / PPT 原生组件', en: 'Word / PPT native plugins unchanged' },
  },
  {
    version: '0.9.3',
    build: 'build 130',
    tag: 'v0.9.3',
    categories: ['workflow', 'parity'],
    headline: {
      zh: '全局 12 类样式支持任意本机 macOS 字体与命名自定义预设',
      en: 'Installed macOS fonts across all 12 styles & named JSON presets',
    },
    highlights: {
      zh: [
        '全局 12 类样式通过原生 FontFamilyPicker 搜索选用任意已安装拉丁/中文字体并写入标准 MTEF FONT_DEF',
        '新增自定义样式预设与排版预设管理体系，支持 JSON 导入导出与全文预检批量套用',
        '修复上下标选区上色、虚线结构框定位与深色模式缩略图红字反色',
      ],
      en: [
        'Pick any installed macOS Latin or CJK font across all 12 global styles with standard MTEF FONT_DEF output',
        'Save, manage, import/export JSON style & layout presets and reuse them via CLI --preset',
        'Fixes script selection coloring, dashed outline alignment, and dark-mode red thumbnail inversion',
      ],
    },
    pluginNote: { zh: '未改动 Word / PPT 原生组件', en: 'Word / PPT native plugins unchanged' },
  },
  {
    version: '0.9.2',
    build: 'build 129',
    tag: 'v0.9.2',
    categories: ['perf', 'parity'],
    headline: {
      zh: '全栈 15 项深度修复、并发吞吐提速与 Word 原生组件 0.0.47',
      en: '15 end-to-end fixes, throughput upgrades & Word helper 0.0.47',
    },
    highlights: {
      zh: [
        '消除 MTEF renderNodes 的 O(n²) 切片复制，OPC 引用计数清理孤儿对象使 3 轮副本从 1.48 MB 降至 395 KB',
        '对照 78 条 Windows MathType 7.8 实测真值，宽/高/深三项全等升至 51/78，基线全等 74/78',
        'Word 原生组件 0.0.47 补齐 /api/native-ack 退避重试，可选 PowerPoint 组件 0.1.1 接入长轮询',
      ],
      en: [
        'Eliminates O(n²) MTEF slicing and prunes orphaned OLE/PNG parts via OPC refcounting (1.48 MB → 395 KB)',
        'Raises exact W/H/baseline matches vs. Windows MathType 7.8 to 51/78 and exact baselines to 74/78',
        'Ships Word helper 0.0.47 with bounded ACK retry and PowerPoint bridge 0.1.1 with waitMs long-polling',
      ],
    },
    pluginNote: { zh: '更新 Word 原生组件 0.0.47', en: 'Updates Word native helper to 0.0.47' },
  },
  {
    version: '0.9.0',
    build: 'build 127',
    tag: 'v0.9.0',
    categories: ['workflow', 'perf', 'parity'],
    headline: {
      zh: '独立无头 CLI、stdio MCP、6 格式导出与 80 公式双向实测',
      en: 'Headless CLI, stdio MCP server, 6-format export & 80-formula round-trip',
    },
    highlights: {
      zh: [
        '与真实 Windows MathType 7.8 完成 80/80 双向打开编辑互测，0 替换乱码，200/200 间距表对齐',
        '首发无头 equationlab CLI、标准 stdio MCP Server、独立无头压缩包与 AI 接入中心',
        '新增 PDF / SVG / 纯矢量 EPS / PNG / TIFF / JPEG 六格式图像导出（最高 1200 DPI）',
        '整机空闲常驻内存由 405.8 MB 降至 293.0 MB（-27.8%）',
      ],
      en: [
        '80/80 two-way round-trip verified with Windows MathType 7.8 (zero replacement glyphs, 200/200 spacing rules)',
        'Introduces headless equationlab CLI, stdio MCP server, standalone archives, and AI Integration Hub',
        'Ships 6-format graphic export (PDF, SVG, vector EPS, PNG, TIFF, JPEG up to 1200 DPI)',
        'Cuts idle RSS memory from 405.8 MB to 293.0 MB (-27.8%)',
      ],
    },
    pluginNote: { zh: '更新 Word 原生组件 0.0.46', en: 'Updates Word native helper to 0.0.46' },
  },
  {
    version: '0.8.8',
    build: 'build 126',
    tag: 'v0.8.8',
    categories: ['perf'],
    headline: {
      zh: '大文档打开提速 36%–55%、MathJax 内存减负 82.9% 与毫秒级写回',
      en: '36%–55% faster large docs, 82.9% less MathJax heap & ~1 ms writeback wakeup',
    },
    highlights: {
      zh: [
        '112 公式论文冷启动首批 8 张缩略图由 1323 ms 降至 597 ms（-54.9%），提前保存提速 97.2%',
        'MathJax 单实例复用使长会话堆内存由 131.35 MiB 降至 22.53 MiB（-82.9%）',
        'Word 原生组件 0.0.45 移除空闲 1 Hz 轮询并引入事件长轮询，隔离写回延迟降至 0.44 ms',
      ],
      en: [
        'Cold first-8 thumbnails on 112-equation thesis drop from 1323 ms to 597 ms (-54.9%); early save -97.2%',
        'Single MathJax instance reuse cuts long-session heap from 131.35 MiB to 22.53 MiB (-82.9%)',
        'Word helper 0.0.45 eliminates idle 1 Hz timers and cuts isolated save wakeup to 0.44 ms',
      ],
    },
    pluginNote: { zh: '更新 Word 原生组件 0.0.45 与透明底功能区图标', en: 'Updates Word helper 0.0.45 & dark-mode ribbon icon' },
  },
];

export const DOC_LINKS = [
  {
    href: 'https://github.com/Ne1ther/EquationLab/blob/main/docs/install.md',
    zh: '安装与排查完整指南',
    en: 'Install & Troubleshooting Guide',
    file: 'docs/install.md',
  },
  {
    href: 'https://github.com/Ne1ther/EquationLab/blob/main/docs/features.md',
    zh: '编辑、样式、编号与导出详解',
    en: 'Editor, Styles, Numbering & Export',
    file: 'docs/features.md',
  },
  {
    href: 'https://github.com/Ne1ther/EquationLab/blob/main/docs/document-tools.md',
    zh: '文档检查与批量整理工具',
    en: 'Document Checks & Batch Tools',
    file: 'docs/document-tools.md',
  },
  {
    href: 'https://github.com/Ne1ther/EquationLab/blob/main/skills/equation-lab/references/installing.md',
    zh: 'CLI / MCP / AI 客户端配置参考',
    en: 'CLI / MCP / AI Client Reference',
    file: 'skills/equation-lab/references/installing.md',
  },
  {
    href: 'https://github.com/Ne1ther/EquationLab/blob/main/docs/issue-status.md',
    zh: 'GitHub 反馈定位与修复进度',
    en: 'GitHub Issue Status & Fixes',
    file: 'docs/issue-status.md',
  },
  {
    href: 'https://github.com/Ne1ther/EquationLab/blob/main/docs/releases.md',
    zh: '全版本更新记录',
    en: 'Full Release Changelog',
    file: 'docs/releases.md',
  },
];
