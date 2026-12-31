import {
  Fragment,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import {
  ArchiveIcon,
  ArrowRightIcon,
  CalendarIcon,
  CameraIcon,
  CheckCircledIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  Cross2Icon,
  FileTextIcon,
  ImageIcon,
  MagnifyingGlassIcon,
  Pencil1Icon,
  ShuffleIcon,
  PersonIcon,
} from "@radix-ui/react-icons";
import * as Dialog from "@radix-ui/react-dialog";
import { MotionConfig } from "motion/react";
import { Capacitor } from "@capacitor/core";
import { Directory, Encoding, Filesystem } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";
import { FlowStack, KeyboardInput, KeyboardTextarea, MobileScroll, useFlow, useKeyboard, type FlowControls, type FlowScreen } from "./mobile";
import type { OcrProgress } from "./ocr";
import { adjustCrop, adjustedOcrImage, cropQuestionImage, type OcrAdjustments, type Crop, type CropDrag, type CropPoint } from "./question-crop";
import { createBackupBlob, parseBackupFile } from "./wrongbook-backup";
import {
  classifyQuestion,
  libraryGroupsWithCounts,
  makeReviewQueue,
  normalizeClassification,
  questionTypes,
  questionsForGroup,
  UNCATEGORIZED,
  type LibraryGroup,
  type StoredQuestion,
} from "./wrongbook-model";
import {
  addQuestion,
  clearQuestions as clearStoredQuestions,
  deleteQuestion,
  importQuestions as importStoredQuestions,
  listQuestions,
  updateQuestion,
  writeGeneratedAnswer,
} from "./wrongbook-store";
import { dueFirst, filters, reasons, relatedTo, searchHit, tags } from "./search";
import { calendarDay as localDay, planGroups, gradePractice, formatStudyDate, isDue, masteryOf, questionStatus, reviewQuestion, studyMetrics, wrongCount } from "./study-metrics";
import { useOfflineStatus } from "./offline-status";
import type { OcrDetails } from "./ocr-quality";
import { SolvePreview } from "./SolvePreview";
import { SolveSettings, useSolveConnection } from "./SolveConnection";
import { solveQuestion, SolveTrialInactive } from "./solve-client";
import { checkCorrection, pendingAnswer } from "./answers";
import quotes from "./quotes.json";
import "./ticang-redesign.css";

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const targetChoices = ["大学课程", "考研数学", "公务员考试", "高中课程", UNCATEGORIZED];
const subjectChoices = ["高等数学", "线性代数", "概率论", "行政职业能力测验", "申论", "语文", "英语", "物理", "化学", UNCATEGORIZED];

const studyIcons = {
  sigma: <path d="M18 5H7l6 7-6 7h11" />,
  briefcase: <><rect x="2" y="7" width="20" height="14" rx="2" /><path d="M16 7V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2" /></>,
  book: <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />,
  cap: <path d="M22 9L12 4 2 9l10 5 10-5zM6 11.5V16c0 1.7 2.7 3 6 3s6-1.3 6-3v-4.5M22 9v5" />,
  inbox: <path d="M22 12h-6l-2 3h-4l-2-3H2M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />,
  grid: <>{[3, 14].flatMap(x => [3, 14].map(y => <rect key={x * 100 + y} x={x} y={y} width="7" height="7" rx="1.5" />))}</>,
  review: <path d="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 2" />,
  stats: <><path d="M3 3v18h18" /><rect x="7" y="12" width="3" height="6" rx="1" /><rect x="12" y="8" width="3" height="10" rx="1" /><rect x="17" y="5" width="3" height="13" rx="1" /></>,
  me: <><circle cx="12" cy="8" r="4" /><path d="M4 21c0-4 3.6-6.5 8-6.5s8 2.5 8 6.5" /></>,
  camera: <><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" /><circle cx="12" cy="13" r="4" /></>,
};

function StudyIcon({ name }: { name: keyof typeof studyIcons }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{studyIcons[name]}</svg>;
}

type Bank = { target: string; subject: string };
function readBank(): Bank | null {
  try {
    const bank = JSON.parse(localStorage.getItem("ticang.bank") ?? "null");
    if (typeof bank?.target === "string" && typeof bank.subject === "string" &&
        ![bank.target, bank.subject].some(v => normalizeClassification(v) === UNCATEGORIZED)) return bank;
  } catch { /* use the picker */ }
  return null;
}

type WrongbookSession = {
  bank: Bank | null;
  chooseBank: (bank: Bank) => void;
  questions: StoredQuestion[];
  loadState: "loading" | "ready" | "error";
  loadError: string;
  toast: string;
  showToast: (message: string) => void;
  retryQuestionLoad: () => void;
  pendingQuestionIds: ReadonlySet<string>;
  dataMutationPending: boolean;
  saveQuestion: (question: StoredQuestion) => Promise<void>;
  saveGeneratedAnswer: typeof writeGeneratedAnswer;
  editQuestion: (question: StoredQuestion) => Promise<void>;
  removeQuestion: (id: string) => Promise<void>;
  importQuestionBatch: (questions: readonly StoredQuestion[]) => Promise<{ added: number; skipped: number }>;
  clearAllQuestions: () => Promise<void>;
};

const WrongbookContext = createContext<WrongbookSession | null>(null);

function useWrongbook() {
  const session = useContext(WrongbookContext);
  if (!session) throw new Error("WrongbookContext is missing");
  return session;
}

function ClassificationField({ field, label, presets, value, onChange, disabled = false }: {
  field: "target" | "subject";
  label: string;
  presets: readonly string[];
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const { questions } = useWrongbook();
  const labelId = useId();
  const keyboard = useKeyboard();
  const choices = [...new Set([...presets, ...questions.map((question) => normalizeClassification(question[field]))])]
    .filter(choice => choice !== UNCATEGORIZED);
  return (
    <section className="form-section" aria-labelledby={labelId}>
      <h3 id={labelId}>{label}</h3>
      <div className="choice-row">
        {choices.map((choice) => (
          <button key={choice} type="button" className="choice-chip" aria-pressed={value.trim() === choice} disabled={disabled} onClick={() => onChange(choice)}>{choice}</button>
        ))}
      </div>
      <KeyboardInput className="classification-input" aria-labelledby={labelId} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)} onBlur={(event) => {
        if (!(event.relatedTarget instanceof HTMLInputElement || event.relatedTarget instanceof HTMLTextAreaElement)) keyboard.hide();
      }} placeholder={`选择或输入${label}`} />
    </section>
  );
}

function BankPicker({ done }: { done: () => void }) {
  const { bank, chooseBank } = useWrongbook();
  const [target, setTarget] = useState(bank?.target ?? "");
  const [subject, setSubject] = useState(bank?.subject ?? "");
  return <main className="confirm-content">
    <ClassificationField field="target" label="题库" presets={targetChoices} value={target} onChange={setTarget} />
    <ClassificationField field="subject" label="科目" presets={subjectChoices} value={subject} onChange={setSubject} />
    <button className="primary-button" disabled={[target, subject].some(v => normalizeClassification(v) === UNCATEGORIZED)}
      onClick={() => {
        chooseBank({ target: target.trim(), subject: subject.trim() });
        done();
      }}>使用这个题库</button>
  </main>;
}

function bankScreen(after?: () => void): FlowScreen {
  return overlayScreen("bank", "选择题库与科目", "连续录入会沿用本次选择", flow =>
    <BankPicker done={() => { flow.pop(); after?.(); }} />);
}

function BankButton() {
  const { bank } = useWrongbook();
  const flow = useFlow();
  return <button className="bank-button" onClick={() => flow.push(bankScreen())}>
    {bank ? bank.target + " · " + bank.subject + "　切换" : "选择题库与科目"}
  </button>;
}

function Answer({ q }: { q: StoredQuestion }) {
  return <div className="answer show">
    <span className="a-label">{q.answer ? q.source || "历史答案" : pendingAnswer} {q.verification}</span>
    <p>{q.answer || "无法确定 · 可在详情核对原图、重试识别或补充答案"}</p>
    {q.source === "AI 生成答案" && <small>AI 生成，请对照原图核对，不保证全对</small>}
    {q.points && <p>{q.points}</p>}
    {q.workingAnswer && <p>我的试答 · {q.workingAnswer}</p>}
    {q.latexNote && <p>LaTeX 备注 · <code className="local-math-source">{q.latexNote}</code></p>}
    {q.image.size > 0 && <p>题干 · {q.prompt}</p>}
    {q.note && <p>笔记 · {q.note}</p>}
  </div>;
}

function StoredImage({ image, alt, className, fallback }: { fallback?: string; image: Blob; alt: string; className: string }) {
  const [source, setSource] = useState("");

  useEffect(() => {
    if (!image.size) {
      setSource("");
      return;
    }
    const url = URL.createObjectURL(image);
    setSource(url);
    return () => URL.revokeObjectURL(url);
  }, [image]);

  if (source === "failed") return fallback ? <div><small>原图无法显示，请核对题干</small><p>{fallback}</p></div> : <span>图片无法显示</span>;
  return source ? <img key={source} onError={() => setSource("failed")} loading="lazy" decoding="async" className={className} src={source} alt={alt} draggable={false} /> : null;
}

function ReviewSession({ queueIds }: { queueIds: string[] }) {
  const { questions } = useWrongbook();
  const [currentId, setCurrentId] = useState(queueIds[0] ?? "");
  const [showAnswer, setShowAnswer] = useState(false);
  const questionsById = new Map(questions.map((question) => [question.id, question]));
  const queue = queueIds.flatMap((id) => {
    const question = questionsById.get(id);
    return question ? [question] : [];
  });
  const liveIndex = queue.findIndex((question) => question.id === currentId);
  const removedIndex = queueIds.indexOf(currentId);
  const index = liveIndex >= 0 ? liveIndex : Math.min(Math.max(removedIndex, 0), queue.length - 1);
  const question = queue[index];

  useEffect(() => {
    if (question?.id === currentId) return;
    setCurrentId(question?.id ?? "");
    setShowAnswer(false);
  }, [currentId, question?.id]);

  if (!question) {
    return <MobileScroll className="app-screen review-page"><main className="review-content empty-library">还没有可复习的错题</main></MobileScroll>;
  }

  return (
    <MobileScroll className="app-screen review-page">
      <main className="review-content">
        <div className="review-meta">
          <span>第 {index + 1} / {queue.length} 题</span>
          <span>{question.subject} · {question.questionType}</span>
        </div>
        <article className="review-card">
          <StoredImage fallback={question.prompt} image={question.image} alt="原题图片" className="review-image" />
          {!question.image.size && <h2>{question.prompt}</h2>}
          {showAnswer ? (
            <div className="answer-text">
              <Answer q={question} />
            </div>
          ) : null}
        </article>
        <div className="review-actions">
          <button className="secondary-button" type="button" onClick={() => setShowAnswer((value) => !value)}>
            {showAnswer ? "隐藏答案" : "显示答案"}
          </button>
          <button className="primary-button" type="button" onClick={() => {
            setCurrentId(queue[(index + 1) % queue.length].id);
            setShowAnswer(false);
          }}>
            下一题
          </button>
        </div>
      </main>
    </MobileScroll>
  );
}

function reviewScreen(queueIds: string[]): FlowScreen {
  return {
    id: "review",
    headerHeight: 54,
    header: (flow) => (
      <div className="app-header app-header-light">
        <button type="button" className="back-button" aria-label="返回" onClick={flow.pop}><ChevronLeftIcon /></button>
        <h1>刷错题</h1>
        <span className="header-spacer" aria-hidden="true" />
      </div>
    ),
    render: () => <ReviewSession queueIds={queueIds} />,
  };
}

function practice(flow: FlowControls, items: StoredQuestion[]) {
  const ids = dueFirst(items).map(q => q.id);
  flow.push(overlayScreen("practice", "组队复习", "提前练习答对不加速毕业，答错明天再练",
    controls => <TodaySession ids={ids} finish={controls.pop} practiceMode />));
}

function ResultCard({ q, children, action }: { q: StoredQuestion; children?: ReactNode; action?: ReactNode }) {
  const flow = useFlow();
  return <article className="result">
    <button className="result-summary" onClick={() => flow.push(questionScreen(q))}>
      <StoredImage image={q.image} alt="原题缩略图" className="thumb" />
      <span><small>{q.sample} {q.target} · {q.subject}</small>
        <strong>{q.prompt.slice(0, 50)}</strong>
        {children}
        <small>{tags(q, new Date()).join(" · ")}</small>
      </span>
    </button>
    <div className="result-actions">
      <button onClick={() => practice(flow, [q])}>复习此题</button>
      {action}
    </div>
  </article>;
}

const resultPageSize = 30;

function ResultList<T>({ entries, render }: { entries: T[]; render: (entry: T) => ReactNode }) {
  const [limit, setLimit] = useState(resultPageSize);
  return <>
    {entries.slice(0, limit).map(render)}
    {entries.length > limit && <button className="secondary-button"
      onClick={() => setLimit(current => current + resultPageSize)}>
      加载更多 · 已显示 {limit} / {entries.length} 道
    </button>}
  </>;
}

function Related({ base }: { base: StoredQuestion }) {
  const flow = useFlow();
  const { questions } = useWrongbook();
  const matches = relatedTo(base, questions);
  return <>
    {matches.length ? <button className="primary-button" onClick={() => practice(flow, [base, ...matches.map(m => m.q)])}>
      连同原题组队复习 · {matches.length + 1}</button> : <p>暂无符合规则的同类题</p>}
    <ResultList entries={matches} render={({ q, why }) => <ResultCard key={q.id} q={q}><span>{why}</span></ResultCard>} />
  </>;
}

function SearchResults({ items, query, change }: { items: StoredQuestion[]; query: string; change: (text: string) => void }) {
  const flow = useFlow();
  const [filter, setFilter] = useState("");
  const [subject, setSubject] = useState("");
  const [stem, setStem] = useState(false);
  const now = new Date();
  const hits = items.flatMap(q => {
    if (subject && subject !== q.subject || filter && !tags(q, now).includes(filter)) return [];
    const hit = searchHit(q, query.trim(), now, stem);
    return hit ? [{q, hit}] : [];
  });
  const reset = (next: string, onlyStem = false) => {
    setStem(onlyStem);
    setFilter(next);
    setSubject("");
    if (next) change("");
  };
  return <section className="results">
    <select aria-label="筛选科目" value={subject} onChange={event => setSubject(event.target.value)}>
      <option value="">全部科目</option>
      {[...new Set(items.map(q => q.subject))].map(s => <option key={s}>{s}</option>)}
    </select>
    <div className="choice-row">{filters.map(label =>
      <button key={label} className="choice-chip" aria-pressed={filter === label}
        onClick={() => setFilter(filter === label ? "" : label)}>{label}</button>)}
      <button className="choice-chip" aria-pressed={stem} onClick={() => reset("", !stem)}>只搜题干</button>
    </div>
    <small>今天到期含逾期 · 最近添加为近 7 个自然日</small>
    {hits.length ? <button className="primary-button" onClick={() => practice(flow, hits.map(h => h.q))}>复习这批 · {hits.length} 道</button>
      : <><p>没有匹配的题目</p><div className="result-actions">
        <button onClick={() => { reset(""); change(""); }}>放宽筛选</button>
        <button onClick={() => reset("今天到期")}>看全部到期</button>
      </div></>}
    <ResultList key={JSON.stringify([query, filter, subject, stem])} entries={hits} render={({ q, hit }) => <ResultCard q={q} key={q.id} action={
      <button onClick={() => flow.push(overlayScreen("related", "同类题", "按科目、关键词或错因匹配", () => <Related base={q} />))}>同类题</button>}>
      {hit.match && <span>{hit.field} · {hit.before}<mark>{hit.match}</mark>{hit.after}</span>}
    </ResultCard>} />
  </section>;
}

function useStudyClock() {
  const [, setClock] = useState(0);
  useEffect(() => {
    let timer: number;
    const refresh = () => {
      const current = new Date();
      setClock(value => value + 1);
      window.clearTimeout(timer);
      timer = window.setTimeout(refresh, Math.min(30_000, localDay(current, 1).getTime() - current.getTime()));
    };
    refresh();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);
  return new Date();
}

function Plan() {
  const { questions, editQuestion, pendingQuestionIds } = useWrongbook();
  const flow = useFlow();
  const [note, setNote] = useState(() => localStorage.getItem("ticang.plan") ?? "");
  const [status, setStatus] = useState("");
  const [simulate, setSimulate] = useState(false);
  const update = (value: string) => {
    setNote(value);
    try {
      localStorage.setItem("ticang.plan", value);
      setStatus("已保存到本机");
    } catch { setStatus("本机保存失败，请重试"); }
  };
  const now = useStudyClock();
  const groups = planGroups(questions, now);
  const simulated = groups[0].items.filter(q => isDue(q, localDay(now, 1)));
  return <>
    <div className="paper">
      <KeyboardTextarea aria-label="我的复习计划" value={note} placeholder="写下自己的复习安排…" rows={4}
        onChange={e => update(e.target.value)} />
      <div><small role="status">{status}</small><button onClick={() => update("")}>清空便签</button></div>
    </div>
    <button className="secondary-button" onClick={() => setSimulate(!simulate)}>{simulate ? "退出模拟" : "模拟明天再次到期"}</button>
    {simulate && <section><h3>模拟明天 · 新到期 {simulated.length} 道</h3>
      <p>仅预览明天的排期，当前日期及记录不变。</p>
      {simulated.map(q => <div className="result-summary" key={q.id}>
        <StoredImage image={q.image} alt="明天到期原图" className="thumb" />{q.prompt}</div>)}
    </section>}
    {groups.map(({ label, items }, index) => <section key={label}>
      <h3>{label} · {items.length} 道</h3>
      {items.length ? <button className="primary-button" onClick={() => practice(flow, items)}>组队复习</button> : <p className="empty-note">暂无题目</p>}
      <ResultList entries={items} render={q => <ResultCard key={q.id} q={q} action={index === 2 &&
        <button disabled={pendingQuestionIds.has(q.id)} onClick={async () => {
          try {
            await editQuestion(gradePractice(q, false, new Date()));
            setStatus("已打回，明天再练");
          } catch { setStatus("排期保存失败，请重试"); }
        }}>打回没掌握</button>} />} />
    </section>)}
  </>;
}

function planScreen() {
  return overlayScreen("plan", "复习计划", "本机自动保存 · 按本地自然日统计", () => <Plan />);
}

function LibraryView({ flow, group }: { flow: FlowControls; group: LibraryGroup }) {
  const { questions } = useWrongbook();
  const [query, setQuery] = useState("");
  const currentQuestions = questionsForGroup(questions, group.id);
  const isEmpty = currentQuestions.length === 0;
  return (
    <MobileScroll className="app-screen detail-page">
      <main className="detail-content">
        <div className="detail-summary">
          <span>{currentQuestions.length} 道错题</span>
          <p>按保存时间查看，或直接开始一轮复习。</p>
        </div>
        <KeyboardInput className="library-search" type="search" aria-label="搜索错题" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索题目、答案、笔记或分类" />
        <div className="study-actions">
          <button className="secondary-button" type="button" disabled={isEmpty} onClick={() => flow.push(reviewScreen(makeReviewQueue(currentQuestions, false).map(({ id }) => id)))}>
            顺序刷题
          </button>
          <button className="primary-button shuffle-button" type="button" aria-label="乱序刷题" disabled={isEmpty} onClick={() => flow.push(reviewScreen(makeReviewQueue(currentQuestions, true).map(({ id }) => id)))}>
            <ShuffleIcon aria-hidden="true" />乱序刷题
          </button>
        </div>
        <SearchResults items={currentQuestions} query={query} change={setQuery} />
      </main>
    </MobileScroll>
  );
}

function libraryScreen(group: LibraryGroup): FlowScreen {
  return {
    id: `library-${group.id}`,
    headerHeight: 54,
    header: (flow) => (
      <div className="app-header app-header-light">
        <button type="button" className="back-button" aria-label="返回" onClick={flow.pop}><ChevronLeftIcon /></button>
        <h1>{group.title}</h1>
        <span className="header-spacer" aria-hidden="true" />
      </div>
    ),
    render: (flow) => <LibraryView flow={flow} group={group} />,
  };
}


type FormulaNotes = { workingAnswer: string; latexNote: string };

function FormulaFields({ values, change, disabled }: {
  values: FormulaNotes; change: (values: FormulaNotes) => void; disabled?: boolean;
}) {
  const keyboard = useKeyboard();
  return <details className="formula-fields" onBlur={event => {
    if (!(event.relatedTarget instanceof HTMLTextAreaElement || event.relatedTarget instanceof HTMLInputElement)) {
      keyboard.hide();
    }
  }} onToggle={event => {
    if (!event.currentTarget.open) keyboard.hide();
  }}>
    <summary>手写题试答与 LaTeX 备注（选填）</summary>
    <label className="text-field">
      <span>我的试答</span>
      <KeyboardTextarea value={values.workingAnswer} onChange={e => change({ ...values, workingAnswer: e.target.value })}
        disabled={disabled} maxLength={4000} rows={2} placeholder="可用手机手写输入法输入" />
    </label>
    <label className="text-field">
      <span>LaTeX 备注</span>
      <KeyboardTextarea value={values.latexNote} onChange={e => change({ ...values, latexNote: e.target.value })}
        disabled={disabled} maxLength={4000} rows={2} placeholder="以源码保存在本机" />
    </label>
  </details>;
}

function QuestionDetail({ question }: { question: StoredQuestion }) {
  const { questions, pendingQuestionIds, dataMutationPending, editQuestion, removeQuestion, saveGeneratedAnswer } = useWrongbook();
  const liveFlow = useFlow();
  const detailKey = useRef(liveFlow.current.key);
  const storedQuestion = questions.find((item) => item.id === question.id);
  const questionExists = Boolean(storedQuestion);
  const sessionBusy = pendingQuestionIds.has(question.id);
  const [prompt, setPrompt] = useState(question.prompt);
  const [answer, setAnswer] = useState(question.answer);
  const [verification, setVerification] = useState(question.verification);
  const [ocr, setOcr] = useState(question.ocr);
  const [source, setSource] = useState(question.source);
  const [points, setPoints] = useState(question.points);
  const [formula, setFormula] = useState<FormulaNotes>({
    workingAnswer: question.workingAnswer ?? "", latexNote: question.latexNote ?? "",
  });
  const solving = useRef<AbortController | null>(null);
  const verificationHost = useRef<HTMLDivElement>(null);
  const active = liveFlow.current.key === detailKey.current;
  useEffect(() => {
    if (!active) return;
    return () => solving.current?.abort();
  }, [active]);
  const canConnect = active && !answer && !!storedQuestion && !storedQuestion.answer;
  const { site: solveSite, panel, setSite: setSolveSite } = useSolveConnection(canConnect);
  const retry = async () => {
    setBusy(true);
    setError("");
    setStatus("正在核对原图…");
    try {
      const { recognizeQuestion } = await import("./ocr");
      const text = await recognizeQuestion(await selectedFile(question.image, question.crop),
        progress => setStatus(progress.status + " " + Math.round(progress.progress * 100) + "%"));
      const result = checkCorrection({ ...question, answer, ocr: text });
      if (!answer && result.answer) {
        setAnswer(result.answer);
        setSource(result.source);
      }
      setOcr(text);
      setStatus(result.answer ? "已核对原图，请确认后保存修改" : "答案待生成 · 未找到明确订正");
    } catch {
      setError("识别失败，原图已保留，请重试");
      setStatus("");
    } finally {
      setBusy(false);
    }
  };
  const [target, setTarget] = useState(question.target);
  const [subject, setSubject] = useState(question.subject);
  const [questionType, setQuestionType] = useState(question.questionType);
  const [note, setNote] = useState(question.note);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [awaitingSessionSync, setAwaitingSessionSync] = useState(sessionBusy);
  const controlsDisabled = busy || sessionBusy || awaitingSessionSync || dataMutationPending;

  useEffect(() => {
    if (!questionExists && liveFlow.current.key === detailKey.current) liveFlow.pop();
  }, [liveFlow, questionExists]);

  useEffect(() => {
    if (sessionBusy) {
      setAwaitingSessionSync(true);
      return;
    }
    if (!awaitingSessionSync || !storedQuestion) return;
    setPrompt(storedQuestion.prompt);
    setAnswer(storedQuestion.answer);
    setVerification(storedQuestion.verification);
    setOcr(storedQuestion.ocr);
    setSource(storedQuestion.source);
    setPoints(storedQuestion.points);
    setFormula({ workingAnswer: storedQuestion.workingAnswer ?? "", latexNote: storedQuestion.latexNote ?? "" });
    setTarget(storedQuestion.target);
    setSubject(storedQuestion.subject);
    setQuestionType(storedQuestion.questionType);
    setNote(storedQuestion.note);
    setAwaitingSessionSync(false);
  }, [awaitingSessionSync, sessionBusy, storedQuestion]);

  const clearFeedback = () => {
    setStatus("");
    setError("");
  };

  const generate = async (image?: string) => {
    if (!solveSite || !verificationHost.current || controlsDisabled || solving.current || !storedQuestion || answer || storedQuestion.answer) return;
    if (prompt.trim() !== storedQuestion.prompt || ocr !== storedQuestion.ocr) {
      setError("请先保存核对过的题干，再尝试解题");
      return;
    }
    if (checkCorrection(storedQuestion).answer) {
      setError("原图有明确订正，请优先重试识别订正答案");
      return;
    }
    if (prompt.trim() === "原图题（待校对）") {
      setError("请先根据原图补全题干并保存");
      return;
    }
    const scope = image ? "题干和预览选区" : "题干文字";
    if (!window.confirm(`本次先经 Cloudflare Turnstile 人机校验，再将本题的${scope}发送至 DeepSeek。确认已遮挡个人信息并同意？`)) return;
    const controller = new AbortController();
    solving.current = controller;
    clearFeedback();
    setBusy(true);
    setStatus("答案待生成 · 正在人机校验…");
    try {
      if (!solveSite.origin && !navigator.onLine) throw new Error("当前离线，请联网后重试");
      if (!prompt.trim() || prompt.trim().length > 4000) throw new Error("请提供 1–4000 字的可核对题干");
      const result = await solveQuestion(solveSite, verificationHost.current, prompt, controller.signal,
        () => setStatus("答案待生成 · 正在请求解题…"), image);
      if (controller.signal.aborted) return;
      if (result.status === "uncertain") {
        setStatus("答案待生成 · 无法确定，请核对题干后重试");
        return;
      }
      // Once persistence begins the request has completed. Do not offer
      // cancellation after the result can already be committed.
      solving.current = null;
      setStatus("正在保存解题结果…");
      const saved = await saveGeneratedAnswer(storedQuestion, result, controller.signal);
      if (controller.signal.aborted) return;
      if (!saved) {
        setStatus("本机题目已变化，请重新打开详情核对");
        return;
      }
      setAnswer(saved.answer);
      setSource(saved.source);
      setPoints(saved.points);
      setVerification(saved.verification);
      setStatus("AI 生成答案已保存，等待核对");
    } catch (reason) {
      if (!controller.signal.aborted) {
        setError(reason instanceof Error ? reason.message : "解题失败，请重试");
        if (reason instanceof SolveTrialInactive && solveSite.trial) {
          setSolveSite({ ...solveSite, trial: { activated: false } });
        }
      }
      setStatus("答案待生成 · 原图已保留");
    } finally {
      if (controller.signal.aborted) setStatus("答案待生成 · 已取消");
      solving.current = null;
      setBusy(false);
    }
  };

  const save = async () => {
    if (controlsDisabled) return;
    clearFeedback();
    if (!prompt.trim()) {
      setError("请填写题目文字");
      return;
    }
    setBusy(true);
    const staleSolution = source === "AI 生成答案" && prompt.trim() !== (storedQuestion ?? question).prompt;
    const updated: StoredQuestion = {
      ...(storedQuestion ?? question),
      prompt: prompt.trim(),
      answer: answer.trim(),
      ocr, verification, points,
      workingAnswer: formula.workingAnswer.trim() || undefined,
      latexNote: formula.latexNote.trim() || undefined,
      source: !answer.trim() ? pendingAnswer : source,
      answerAt: answer.trim() !== (storedQuestion ?? question).answer ? new Date().toISOString() : (storedQuestion ?? question).answerAt,
      target: normalizeClassification(target),
      subject: normalizeClassification(subject),
      questionType,
      note: note.trim(),
      updatedAt: new Date().toISOString(),
    };
    if (staleSolution) {
      updated.answer = "";
      updated.source = pendingAnswer;
      updated.points = undefined;
      updated.verification = undefined;
      updated.answerAt = new Date().toISOString();
    }
    try {
      await editQuestion(updated);
      if (staleSolution) {
        setAnswer("");
        setSource(pendingAnswer);
        setPoints(undefined);
        setVerification(undefined);
      }
      setTarget(updated.target);
      setSubject(updated.subject);
      if (questionsForGroup([question], "uncategorized").length && !questionsForGroup([updated], "uncategorized").length &&
          liveFlow.current.key === detailKey.current) liveFlow.pop();
      setStatus("已保存");
    } catch {
      setError("保存失败，请重试");
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (controlsDisabled) return;
    if (!window.confirm(`确定删除“${question.prompt.slice(0, 24)}”吗？`)) return;
    setBusy(true);
    clearFeedback();
    try {
      await removeQuestion(question.id);
    } catch {
      setError("删除失败，请重试");
      setBusy(false);
    }
  };

  return (
    <MobileScroll className="app-screen confirm-page">
      <main className="confirm-content">
        <StoredImage image={storedQuestion?.image ?? question.image} alt="原题图片" className="review-image" />
        <label className="text-field question-preview">
          <span>题目文字</span>
          <KeyboardTextarea aria-label="题目文字" value={prompt} disabled={controlsDisabled} onChange={(event) => {
            clearFeedback();
            setPrompt(event.target.value);
          }} rows={5} />
        </label>
        {question.image.size > 0 && <p>公式 / 手写可能出错，请对照原图修正</p>}
        <ClassificationField field="target" label="学习目标" presets={targetChoices} value={target} disabled={controlsDisabled} onChange={(value) => { clearFeedback(); setTarget(value); }} />
        <ClassificationField field="subject" label="科目" presets={subjectChoices} value={subject} disabled={controlsDisabled} onChange={(value) => { clearFeedback(); setSubject(value); }} />
        <section className="form-section" aria-labelledby="detail-question-type-label">
          <h3 id="detail-question-type-label">题型</h3>
          <div className="choice-row">
            {questionTypes.map((choice) => (
              <button key={choice} type="button" className="choice-chip" aria-pressed={questionType === choice} disabled={controlsDisabled} onClick={() => {
                clearFeedback();
                setQuestionType(choice);
              }}>{choice}</button>
            ))}
          </div>
        </section>
        <label className="text-field">
          <span>正确答案 · {answer ? source || "历史答案" : pendingAnswer}</span>
          <KeyboardTextarea aria-label="正确答案" value={answer} disabled={controlsDisabled} onChange={(event) => {
            clearFeedback();
            setSource("用户修改");
            setPoints(undefined);
            setVerification(undefined);
            setAnswer(event.target.value);
          }} rows={2} />
        </label>
        {source === "AI 生成答案" && <p>AI 生成，请对照原图核对，不保证全对</p>}
        {points && <p>{points}</p>}
        {canConnect && !controlsDisabled && panel}
        {canConnect && !controlsDisabled && solveSite && (!solveSite.trial || solveSite.trial.activated) &&
          (prompt.trim() !== storedQuestion.prompt || ocr !== storedQuestion.ocr || prompt.trim() === "原图题（待校对）"
            ? <p>请先核对题干并保存修改，再尝试解题。</p>
            : checkCorrection(storedQuestion).answer
              ? <p>原图有明确订正，请优先重试识别订正答案。</p>
              : <SolvePreview key={storedQuestion.id} question={storedQuestion} send={generate} />)}
        {solving.current && <button className="choice-chip" type="button" onClick={() => solving.current?.abort()}>取消解题</button>}
        <div ref={verificationHost} />
        <div className="choice-row">
          {answer ? ["已确认", "存疑"].map(v => <button key={v} className="choice-chip" disabled={controlsDisabled}
            aria-pressed={verification === v} onClick={() => setVerification(v)}>{v}</button>)
            : question.image.size > 0 && <button className="choice-chip" disabled={controlsDisabled} onClick={retry}>重试识别订正答案</button>}
        </div>
        <label className="text-field">
          <span>个人笔记</span>
          <KeyboardTextarea value={note} disabled={controlsDisabled} onChange={(event) => {
            clearFeedback();
            setNote(event.target.value);
          }} placeholder="记录错误原因或解题提醒" rows={3} />
        </label>
        <FormulaFields values={formula} change={values => { clearFeedback(); setFormula(values); }} disabled={controlsDisabled} />
        {status ? <p className="recognition-status" role="status">{status}</p> : null}
        {error ? <p className="form-error" role="alert">{error}</p> : null}
        <button className="primary-button" type="button" disabled={controlsDisabled} onClick={save}>{busy ? "处理中…" : "保存修改"}</button>
        <button className="secondary-button delete-question-button" type="button" disabled={controlsDisabled} onClick={remove}>删除错题</button>
      </main>
    </MobileScroll>
  );
}

function questionScreen(question: StoredQuestion): FlowScreen {
  return {
    id: `question-${question.id}`,
    headerHeight: 54,
    header: (flow) => (
      <div className="app-header app-header-light">
        <button type="button" className="back-button" aria-label="返回" onClick={flow.pop}><ChevronLeftIcon /></button>
        <h1>错题详情</h1>
        <span className="header-spacer" aria-hidden="true" />
      </div>
    ),
    render: () => <QuestionDetail question={question} />,
  };
}

async function selectedFile(image: Blob, crop?: Crop) {
  const file = new File([image], "original", { type: image.type });
  if (!crop) return file;
  const photo = new Image();
  photo.src = URL.createObjectURL(image);
  try {
    await photo.decode();
    return await cropQuestionImage(photo, crop, file);
  } finally {
    URL.revokeObjectURL(photo.src);
  }
}

function newQuestionId() {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  // WebView before Chromium 92 has getRandomValues but lacks randomUUID.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

function ConfirmQuestion({ flow, image, crop, recognizedText, manual, emptyResult, onSaved, details, recognitionImage }: {
  flow: FlowControls; crop?: Crop; image: File | null; recognizedText: string; manual: boolean;
  emptyResult: boolean; onSaved?: () => void; details?: OcrDetails; recognitionImage?: File;
}) {
  const { bank, saveQuestion, loadState, loadError, retryQuestionLoad } = useWrongbook();
  const keyboard = useKeyboard();
  const currentFlow = useFlow();
  const editorKey = useRef(flow.current.key).current;
  const stillEditing = useRef(false);
  stillEditing.current = currentFlow.current.key === editorKey;
  const savingRef = useRef(false);
  const [prompt, setPrompt] = useState(recognizedText);
  const [questionType, setQuestionType] = useState(() => classifyQuestion(recognizedText).questionType);
  const [ocr, setOcr] = useState(recognizedText);
  const [quality, setQuality] = useState(details);
  const [formula, setFormula] = useState<FormulaNotes>({ workingAnswer: "", latexNote: "" });
  const [recognition, setRecognition] = useState("");
  const reread = async () => {
    if (!image || recognition) return;
    setPrompt("");
    setOcr("");
    setQuality(undefined);
    setError("");
    setRecognition("准备识别…");
    try {
      const { recognizeQuestion } = await import("./ocr");
      const text = await recognizeQuestion(recognitionImage ?? await selectedFile(image, crop),
        next => setRecognition(next.status + " " + Math.round(next.progress * 100) + "%"), undefined, undefined, setQuality);
      setPrompt(text);
      setOcr(text);
      if (!text) setError("未识别到文字，可直接保存原图");
    } catch {
      setError("识别失败，可重试或直接保存原图");
    } finally {
      setRecognition("");
    }
  };
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const save = async () => {
    if (!bank || savingRef.current || !stillEditing.current || recognition) return;
    if (!image?.size && !prompt.trim()) {
      setError("请填写题目文字");
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setError("");
    const question: StoredQuestion = {
      id: newQuestionId(),
      prompt: prompt.trim() || "原图题（待校对）",
      sample: image?.name.startsWith("示例-") ? "示例" : undefined,
      crop, ocr,
      workingAnswer: formula.workingAnswer.trim() || undefined,
      latexNote: formula.latexNote.trim() || undefined,
      answer: "", source: pendingAnswer, answerAt: new Date().toISOString(),
      ...bank,
      questionType,
      note: note.trim(),
      createdAt: new Date().toISOString(),
      image: image ?? new Blob(),
    };
    try {
      await saveQuestion(question);
      if (!stillEditing.current) return;
      if (onSaved) onSaved();
      else flow.pop();
    } catch {
      setError("保存失败，请重试");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <MobileScroll className="app-screen confirm-page">
      <main className="confirm-content" onBlur={event => {
        if (event.target instanceof HTMLTextAreaElement &&
            !(event.relatedTarget instanceof HTMLTextAreaElement || event.relatedTarget instanceof HTMLInputElement)) {
          keyboard.hide();
        }
      }}>
        <div className={`recognition-status${manual ? " recognition-status-manual" : ""}`} role="status">
          {manual ? <FileTextIcon aria-hidden="true" /> : <CheckIcon aria-hidden="true" />}
          <span>{emptyResult ? "未识别到清晰文字，可直接保存原图" : manual ? "等待手动录入" : "识别完成"}</span>
        </div>
        <label className="text-field question-preview">
          <span>{image ? "识别结果" : "题目文字"}</span>
          <KeyboardTextarea aria-label="识别结果" disabled={!!recognition} value={prompt} onChange={(event) => setPrompt(event.target.value)} placeholder="输入或修正识别出的题目文字" rows={5} />
        </label>
        {quality && <OcrHints quality={quality} />}
        {image && <>
          <StoredImage image={image} alt="原题图片" className="review-image" />
          <p>公式 / 手写可能出错，请对照原图修正</p>
          <button className="secondary-button" disabled={saving || !!recognition} onClick={reread}>{recognition || (crop ? "清空并重识原选区" : "清空并重识整图")}</button>
        </>}
        <p>保存后本地查找明确订正，其余答案待生成。</p>
        <section className="form-section" aria-labelledby="question-type-label">
          <h3 id="question-type-label">题型</h3>
          <div className="choice-row">
            {questionTypes.map((choice) => (
              <button key={choice} type="button" className="choice-chip" aria-pressed={questionType === choice} onClick={() => setQuestionType(choice)}>{choice}</button>
            ))}
          </div>
        </section>
        <label className="text-field">
          <span>个人笔记</span>
          <KeyboardTextarea value={note} onChange={(event) => setNote(event.target.value)} placeholder="记录错误原因或解题提醒" rows={3} />
        </label>
        <FormulaFields values={formula} change={setFormula} disabled={saving} />
        {loadError ? (
          <div>
            <p className="form-error" role="alert">{loadError}</p>
            <button className="secondary-button" type="button" onClick={retryQuestionLoad}>重试加载题库</button>
          </div>
        ) : null}
        {error ? <p className="form-error" role="alert">{error}</p> : null}
        <button className="primary-button" type="button" aria-label="保存错题" disabled={!bank || !!recognition || saving || loadState !== "ready"} onClick={save}>{saving ? "保存中…" : "保存错题"}</button>
      </main>
    </MobileScroll>
  );
}

function OcrHints({ quality }: { quality: OcrDetails }) {
  if (!quality.low.length && quality.tilt === null) return null;
  return <div className="ocr-hints">
    {quality.low.length > 0 && <>
      <p>黄底提示字符或整词置信度较低，请对照原图修正</p>
      <p className="ocr-transcription">{quality.low.map(({ start, end }, index) => <Fragment key={start}>
        {quality.transcript.slice(quality.low[index - 1]?.end ?? 0, start)}<mark>{quality.transcript.slice(start, end)}</mark>
      </Fragment>)}{quality.transcript.slice(quality.low[quality.low.length - 1]?.end)}</p>
    </>}
    {quality.tilt !== null && <p>检测到多行文字可能倾斜约 {Math.abs(quality.tilt)}°，可返回选图调整角度后重识。</p>}
  </div>;
}

function confirmScreen(image: File | null, recognizedText: string, manual: boolean, emptyResult = false,
  onSaved?: () => void, crop?: Crop, details?: OcrDetails, recognitionImage?: File): FlowScreen {
  return {
    id: "confirm",
    headerHeight: 54,
    header: (flow) => (
      <div className="app-header app-header-light">
        <button type="button" className="back-button" aria-label="返回" onClick={flow.pop}><ChevronLeftIcon /></button>
        <BankButton />
        <span className="header-spacer" aria-hidden="true" />
      </div>
    ),
    render: (flow) => <ConfirmQuestion recognitionImage={recognitionImage} crop={crop} details={details} flow={flow} image={image} recognizedText={recognizedText} manual={manual} emptyResult={emptyResult} onSaved={onSaved} />,
  };
}

type ScanTask = { abort: () => void };

function imageSelectionError(files: File[]): string {
  if (files.some((file) => !file.type.startsWith("image/"))) return "请选择图片文件";
  if (files.some(file => !file.size)) return "图片为空，请重新选择";
  if (files.some((file) => file.size > MAX_IMAGE_BYTES)) return "图片不能超过 10 MB";
  return "";
}

function ScanView({ flow, task, initialImages }: { flow: FlowControls; task: ScanTask; initialImages: File[] }) {
  const cameraInput = useRef<HTMLInputElement>(null);
  const galleryInput = useRef<HTMLInputElement>(null);
  const [images, setImages] = useState(() => imageSelectionError(initialImages) ? [] : initialImages);
  const image = images[0];
  const [preview, setPreview] = useState("");
  const [progress, setProgress] = useState<OcrProgress | null>(null);
  const [error, setError] = useState(() => imageSelectionError(initialImages));
  const [recognizing, setRecognizing] = useState(false);
  const photo = useRef<HTMLImageElement>(null);
  const [dimensions, setDimensions] = useState<{ width: number; height: number } | null>(null);
  const [crop, setCrop] = useState<Crop | null>(null);
  const [adjustments, setAdjustments] = useState<OcrAdjustments>({ contrast: false, rotation: 0, enlarge: false });
  const [adjustedPreview, setAdjustedPreview] = useState<File | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const cropGesture = useRef<{ pointerId: number; initial: Crop | null; start: CropPoint; drag: CropDrag } | null>(null);
  type PreparedOcr = ReturnType<typeof import("./ocr").prepareQuestionOcr>;
  const preparedOcr = useRef<Promise<PreparedOcr> | null>(null);
  const recognitionId = useRef(0);
  const recognitionController = useRef<AbortController | null>(null);

  const abortRecognition = useCallback(() => {
    recognitionId.current += 1;
    recognitionController.current?.abort();
    recognitionController.current = null;
    const preparation = preparedOcr.current;
    preparedOcr.current = null;
    if (preparation) void preparation.then((session) => session.dispose()).catch(() => {});
  }, []);

  const prepareOcr = useCallback(() => {
    if (!preparedOcr.current) {
      const preparation: Promise<PreparedOcr> = import("./ocr").then(({ prepareQuestionOcr }) => {
        if (preparedOcr.current !== preparation) throw new DOMException("OCR aborted", "AbortError");
        return prepareQuestionOcr((next) => {
          if (preparedOcr.current === preparation) setProgress(next);
        });
      });
      preparedOcr.current = preparation;
      void preparation.catch(() => {});
    }
    return preparedOcr.current;
  }, []);

  useEffect(() => {
    setRecognizing(false);
    if (image && flow.current.id === "scan") void prepareOcr();
    return abortRecognition;
  }, [image, flow.current.id, prepareOcr, abortRecognition]);

  useEffect(() => {
    task.abort = abortRecognition;
    return () => {
      abortRecognition();
      task.abort = () => {};
    };
  }, [abortRecognition, task]);

  useEffect(() => {
    setCrop(null);
    setAdjustments({ contrast: false, rotation: 0, enlarge: false });
    setDimensions(null);
    cropGesture.current = null;
    if (!image) {
      setPreview("");
      return;
    }
    const url = URL.createObjectURL(image);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [image]);

  const cropPoint = (event: PointerEvent): CropPoint => {
    const box = photo.current!.getBoundingClientRect();
    return { x: Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)), y: Math.max(0, Math.min(1, (event.clientY - box.top) / box.height)) };
  };

  const startCrop = (event: PointerEvent<HTMLDivElement>) => {
    if (recognizing || !dimensions || !photo.current || (event.pointerType === "mouse" && event.button !== 0) || cropGesture.current) return;
    event.preventDefault();
    event.stopPropagation();
    const handle = (event.target as HTMLElement).closest<HTMLElement>("[data-crop-drag]")?.dataset.cropDrag as CropDrag | undefined;
    cropGesture.current = { pointerId: event.pointerId, initial: crop, start: cropPoint(event), drag: handle ?? "new" };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const moveCrop = (event: PointerEvent<HTMLDivElement>) => {
    const gesture = cropGesture.current;
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    setCrop(adjustCrop(gesture.initial, gesture.start, cropPoint(event), gesture.drag));
  };

  const endCrop = (event: PointerEvent<HTMLDivElement>) => {
    if (cropGesture.current?.pointerId !== event.pointerId) return;
    cropGesture.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };

  const keyboardCrop = (event: KeyboardEvent<HTMLButtonElement>, drag: CropDrag) => {
    const delta = ({ ArrowLeft: [-.01, 0], ArrowRight: [.01, 0], ArrowUp: [0, -.01], ArrowDown: [0, .01] } as Record<string, number[]>)[event.key];
    if (!delta || recognizing) return;
    event.preventDefault();
    event.stopPropagation();
    const initial = crop ?? { left: 0, top: 0, right: 1, bottom: 1 };
    const start = { x: drag.endsWith("e") ? initial.right : initial.left, y: drag.startsWith("s") ? initial.bottom : initial.top };
    setCrop(adjustCrop(initial, start, { x: start.x + delta[0], y: start.y + delta[1] }, drag));
  };

  const selectImage = (event: ChangeEvent<HTMLInputElement>) => {
    const selected = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (!selected.length) return;
    const selectionError = imageSelectionError(selected);
    if (!selectionError) setImages(selected);
    setError(selectionError);
    setProgress(null);
  };

  const openEditor = (file: File, text: string, manual: boolean, emptyResult = false, details?: OcrDetails, recognitionImage?: File) => {
    flow.push(confirmScreen(file, text, manual, emptyResult, () => {
      setImages(images.slice(1));
      setProgress(null);
      flow.pop();
      if (images.length === 1) flow.pop();
    }, crop ?? undefined, details, recognitionImage));
  };

  useEffect(() => setAdjustedPreview(null), [image, crop, adjustments]);

  const prepareImage = (file: File, currentPhoto: HTMLImageElement) =>
    adjustedOcrImage(currentPhoto, crop, file, { ...adjustments, enlarge: !!crop && adjustments.enlarge });
  const previewAdjusted = async () => {
    if (!image || !photo.current || previewing) return;
    setPreviewing(true);
    try {
      setAdjustedPreview(await prepareImage(image, photo.current));
    } catch {
      setError("无法生成预览，可继续使用原图");
    } finally {
      setPreviewing(false);
    }
  };

  const startRecognition = async () => {
    if (!image || recognitionController.current) return;
    const requestId = recognitionId.current + 1;
    recognitionId.current = requestId;
    const controller = new AbortController();
    recognitionController.current = controller;
    setRecognizing(true);
    setError("");
    setProgress({ status: "准备识别", progress: 0 });
    try {
      if (!photo.current) throw new Error("图片还未加载完成");
      const selectedImage = await prepareImage(image, photo.current);
      if (requestId !== recognitionId.current) return;
      const session = await prepareOcr();
      const result: { details?: OcrDetails } = {};
      const text = await session.recognize(selectedImage, controller.signal, details => { result.details = details; });
      if (requestId !== recognitionId.current) return;
      openEditor(image, text, !text, !text, result.details, selectedImage);
    } catch (reason) {
      if (requestId !== recognitionId.current || (reason instanceof DOMException && reason.name === "AbortError")) return;
      setError("识别失败，请重试或手动录入");
    } finally {
      if (requestId === recognitionId.current) {
        const preparation = preparedOcr.current;
        preparedOcr.current = null;
        if (preparation) void preparation.then((session) => session.dispose()).catch(() => {});
        recognitionController.current = null;
        setRecognizing(false);
      }
    }
  };

  return (
    <MobileScroll className="app-screen scan-page">
      <main className="scan-content">
        <input ref={cameraInput} className="scan-input" data-testid="camera-input" type="file" accept="image/*" capture="environment" onChange={selectImage} />
        <input ref={galleryInput} className="scan-input" data-testid="gallery-input" type="file" accept="image/*" multiple onChange={selectImage} />
        <section className="scan-guide" aria-label="拍照区域">
          {preview ? <>
            <div className="scan-crop-surface" data-testid="crop-surface" data-scroll-drag="ignore"
              style={{ width: dimensions ? `min(100%, ${430 * dimensions.width / dimensions.height}px)` : "100%" }}
              onPointerDown={startCrop} onPointerMove={moveCrop} onPointerUp={endCrop} onPointerCancel={endCrop}
              onTouchStart={(event) => event.stopPropagation()} onTouchMove={(event) => event.stopPropagation()}>
              <img key={preview} ref={photo} className="scan-preview" src={preview} alt="待识别题目" draggable={false}
                onLoad={(event) => setDimensions({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
                onError={() => setError("图片无法打开，请重新选择或手动录入")} />
              {dimensions ? <div className="scan-crop-selection" data-testid="crop-selection" style={{
                left: `${(crop?.left ?? 0) * 100}%`, top: `${(crop?.top ?? 0) * 100}%`,
                width: `${((crop?.right ?? 1) - (crop?.left ?? 0)) * 100}%`, height: `${((crop?.bottom ?? 1) - (crop?.top ?? 0)) * 100}%`,
              }}>
                {crop ? <button type="button" className="scan-crop-move" data-crop-drag="move" aria-label="移动题目选区"
                  disabled={recognizing} onKeyDown={(event) => keyboardCrop(event, "move")} /> : null}
                {([['nw', '左上'], ['ne', '右上'], ['sw', '左下'], ['se', '右下']] as const).map(([corner, label]) => <button
                  key={corner} type="button" className={`scan-crop-handle scan-crop-${corner}`} data-crop-drag={corner}
                  aria-label={`调整选区${label}角`} disabled={recognizing} onKeyDown={(event) => keyboardCrop(event, corner)} />)}
              </div> : null}
            </div>
            <p className="scan-crop-hint">拖动框选题目，拖四角调整范围。只识别选区，保存时保留完整原图。</p>
            <p className="scan-crop-keyboard">键盘可用 Tab 选中四角或选区，再用方向键调整。</p>
            <button className="scan-crop-reset" type="button" aria-pressed={!crop} disabled={recognizing} onClick={() => setCrop(null)}>使用整张图</button>
          </> : (
            <><CameraIcon aria-hidden="true" /><h2>将整道题放入画面</h2><p>请保持页面平整、文字清晰，图片与公式会随原题一起保留。</p></>
          )}
        </section>
        {image && dimensions && <details className="formula-fields">
          <summary>调整识别图</summary>
          <fieldset disabled={recognizing || previewing}>
            <legend>仅影响识别，保存时使用原图</legend>
            <div className="choice-row">
              <button className="choice-chip" type="button" aria-pressed={adjustments.contrast}
                onClick={() => setAdjustments({ ...adjustments, contrast: !adjustments.contrast })}>增强对比度</button>
              <button className="choice-chip" type="button" aria-pressed={adjustments.enlarge} disabled={!crop}
                onClick={() => setAdjustments({ ...adjustments, enlarge: !adjustments.enlarge })}>放大裁框像素</button>
            </div>
            <label className="ocr-angle">校正倾斜（{adjustments.rotation}°）
              <input type="range" min={-15} max={15} step={1} value={adjustments.rotation}
                onChange={e => setAdjustments({ ...adjustments, rotation: Number(e.target.value) })} />
            </label>
            <button className="secondary-button" type="button" onClick={previewAdjusted}>预览识别范围</button>
          </fieldset>
          {adjustedPreview && <StoredImage image={adjustedPreview} alt="识别调整预览" className="review-image" />}
        </details>}
        {images.length > 1 ? <p className="scan-progress">本批还有 {images.length} 张，保存后继续下一张</p> : null}
        {error ? <p className="form-error scan-error" role="alert">{error}</p> : null}
        {progress ? <div className="scan-progress" role="status"><span>{progress.status}</span><strong>{Math.round(progress.progress * 100)}%</strong></div> : null}
        <div className="scan-source-actions">
          <button className="scan-action" type="button" disabled={recognizing} onClick={() => cameraInput.current?.click()}><CameraIcon aria-hidden="true" /><span>拍照</span></button>
          <button className="scan-action" type="button" disabled={recognizing} onClick={() => galleryInput.current?.click()}><FileTextIcon aria-hidden="true" /><span>从相册选择</span></button>
        </div>
        {image ? (
          <div className="scan-actions">
            <button className="secondary-button" type="button" disabled={recognizing} onClick={() => openEditor(image, "", true)}>手动录入</button>
            <button className="primary-button" type="button" disabled={recognizing} onClick={startRecognition}>{recognizing ? "识别中…" : "开始识别"}</button>
            {error && <button className="secondary-button scan-save-original" type="button" disabled={recognizing}
              onClick={() => openEditor(image, "", true, true)}>仅保留原图…</button>}
          </div>
        ) : null}
      </main>
    </MobileScroll>
  );
}

function scanScreen(initialImages: File[] = []): FlowScreen {
  const task: ScanTask = { abort: () => {} };
  return {
    id: "scan",
    headerHeight: 54,
    header: (flow) => (
      <div className="app-header app-header-dark">
        <button type="button" className="back-button" aria-label="返回" onClick={() => {
          task.abort();
          flow.pop();
        }}><ChevronLeftIcon /></button>
        <BankButton />
        <span className="header-spacer" aria-hidden="true" />
      </div>
    ),
    render: (flow) => <ScanView flow={flow} task={task} initialImages={initialImages} />,
  };
}

function DataManagement() {
  const { questions, loadState, loadError, pendingQuestionIds, dataMutationPending, importQuestionBatch, clearAllQuestions } = useWrongbook();
  const fileInput = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [backupFile, setBackupFile] = useState<File | null>(null);
  const controlsDisabled = busy || loadState !== "ready" || pendingQuestionIds.size > 0 || dataMutationPending;

  useEffect(() => {
    setBackupFile(null);
  }, [questions]);

  const clearFeedback = () => {
    setStatus("");
    setError("");
  };

  const generateBackup = async () => {
    if (controlsDisabled || !window.confirm("备份包含原题照片和个人笔记，且未加密。继续生成吗？")) return;
    clearFeedback();
    setBackupFile(null);
    setBusy(true);
    try {
      const blob = await createBackupBlob(questions);
      const date = new Date().toISOString().slice(0, 10);
      setBackupFile(new File([blob], `ticang-${date}.ticang.json`, { type: "application/json" }));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "备份生成失败，请重试");
    } finally {
      setBusy(false);
    }
  };

  const shareBackup = async () => {
    if (controlsDisabled || !backupFile) return;
    clearFeedback();
    setBusy(true);
    const shareData = { files: [backupFile], title: "题仓完整备份" };
    try {
      if (Capacitor.isNativePlatform()) {
        const { uri } = await Filesystem.writeFile({
          path: backupFile.name,
          data: await backupFile.text(),
          directory: Directory.Cache,
          encoding: Encoding.UTF8,
        });
        await Share.share({
          files: [uri],
          title: "题仓完整备份",
          dialogTitle: "分享或保存题仓备份",
        });
      } else if (navigator.share && (!navigator.canShare || navigator.canShare(shareData))) {
        await navigator.share(shareData);
      } else {
        const url = URL.createObjectURL(backupFile);
        const link = document.createElement("a");
        link.href = url;
        link.download = backupFile.name;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 0);
      }
      setStatus("备份已导出");
    } catch (reason) {
      if (reason instanceof Error && reason.name === "AbortError") return;
      setError(reason instanceof Error ? reason.message : "备份导出失败，请重试");
    } finally {
      setBusy(false);
    }
  };

  const importBackup = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file || controlsDisabled) return;
    clearFeedback();
    setBusy(true);
    try {
      const incoming = await parseBackupFile(file);
      const { added, skipped } = await importQuestionBatch(incoming);
      setStatus(`导入完成：新增 ${added} 道，跳过 ${skipped} 道`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "备份导入失败，请重试");
    } finally {
      setBusy(false);
    }
  };

  const clearAll = async () => {
    if (controlsDisabled || !window.confirm("确定要清空全部题库吗？")) return;
    if (!window.confirm(`将永久删除 ${questions.length} 道错题，此操作无法撤销。继续吗？`)) return;
    clearFeedback();
    setBusy(true);
    try {
      await clearAllQuestions();
      setStatus("题库已清空");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "清空题库失败，请重试");
    } finally {
      setBusy(false);
    }
  };

  return (
    <MobileScroll className="app-screen detail-page">
      <main className="detail-content">
        <div className="detail-summary">
          <span>{loadState === "ready" ? `当前共 ${questions.length} 道错题` : "题库数据尚未就绪"}</span>
          <p>清除浏览器数据会丢失本机题库，请及时导出备份。完整备份包含原题照片和个人笔记，文件未加密，请妥善保管。</p>
        </div>
        <input ref={fileInput} className="scan-input" data-testid="backup-input" type="file" accept=".json,application/json" onChange={importBackup} />
        <div className="management-actions">
          <button className="primary-button" type="button" disabled={controlsDisabled} onClick={generateBackup}>生成完整备份</button>
          <button className="secondary-button" type="button" disabled={controlsDisabled || !backupFile} onClick={shareBackup}>分享或下载</button>
          <button className="secondary-button" type="button" disabled={controlsDisabled} onClick={() => fileInput.current?.click()}>导入备份</button>
          <button className="danger-button" type="button" disabled={controlsDisabled} onClick={clearAll}>清空全部题库</button>
        </div>
        {busy && <p role="status">正在处理本机数据…</p>}
        {status || backupFile ? <p className="recognition-status" role="status">{status || "完整备份已生成，可点击“分享或下载”"}</p> : null}
        {loadError || error ? <p className="form-error" role="alert">{loadError || error}</p> : null}
      </main>
    </MobileScroll>
  );
}

function solveSettingsScreen(): FlowScreen {
  return {
    id: "solve-settings",
    headerHeight: 54,
    header: flow => (
      <div className="app-header app-header-light">
        <button type="button" className="back-button" aria-label="返回" onClick={flow.pop}><ChevronLeftIcon /></button>
        <h1>云解题连接 / 激活</h1>
        <span className="header-spacer" aria-hidden="true" />
      </div>
    ),
    render: () => <MobileScroll className="app-screen detail-page">
      <main className="detail-content"><SolveSettings /></main>
    </MobileScroll>,
  };
}

function dataManagementScreen(): FlowScreen {
  return {
    id: "data-management",
    headerHeight: 54,
    header: (flow) => (
      <div className="app-header app-header-light">
        <button type="button" className="back-button" aria-label="返回" onClick={flow.pop}><ChevronLeftIcon /></button>
        <h1>数据管理</h1>
        <span className="header-spacer" aria-hidden="true" />
      </div>
    ),
    render: () => <DataManagement />,
  };
}

function Quote({ day }: { day: number }) {
  const [index, setIndex] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("ticang.quote") ?? "null");
      if (saved?.day === day && quotes[saved.index]) return saved.index as number;
    } catch { /* use calendar rotation */ }
    return day % quotes.length;
  });
  const quote = quotes[index];
  const next = () => {
    const value = (index + 1) % quotes.length;
    setIndex(value);
    try { localStorage.setItem("ticang.quote", JSON.stringify({ day, index: value })); } catch { /* session only */ }
  };
  return <div className="daily">
    <p className="motto">{quote.text}</p>
    {quote.translation && <p>{quote.translation}</p>}
    <div><a href={quote.url} target="_blank" rel="noreferrer">{quote.author} · {quote.region} · {quote.work} {quote.year}</a>
      <button onClick={next}>换一句</button></div>
  </div>;
}

const greeting = (hour: number) => hour < 6 || hour >= 23 ? "夜深了" : hour < 11 ? "早上好" : hour < 13 ? "中午好" : hour < 18 ? "下午好" : "晚上好";
const tabs = [
  { id: "home", label: "题库", icon: "book" }, { id: "review", label: "复习", icon: "review" },
  { id: "stats", label: "数据", icon: "stats" }, { id: "me", label: "我的", icon: "me" },
] as const;
const categoryColors: Record<LibraryGroup["icon"], string> = {
  sigma: "blue", briefcase: "teal", book: "amber", cap: "green", inbox: "coral", grid: "plain",
};
function QuestionTag({ question }: { question: StoredQuestion }) {
  const { target, subject } = question;
  const color = target === UNCATEGORIZED || subject === UNCATEGORIZED || target === "高中课程"
    ? "amber" : target === "公务员考试" || subject.includes("英语") ? "teal" : "blue";
  return <span className={`tag ${color}`}>{[...new Set([target, subject])].filter(Boolean).join(" · ")}</span>;
}

const percent = (part: number, total: number) => total ? Math.round(part * 100 / total) : 0;
const calendarDay = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());

function groupData(questions: readonly StoredQuestion[], id: string, now: Date) {
  const items = questionsForGroup(questions, id);
  return {
    items,
    due: items.filter((q) => isDue(q, now)).length,
    master: masteryOf(items, now),
    updated: formatStudyDate(items.map((q) => q.updatedAt ?? q.createdAt).sort().pop(), now),
  };
}

function ProgressBar({ value, coral = false }: { value: number; coral?: boolean }) {
  return <span className="bar" aria-label={coral ? "待处理" : `掌握率 ${value}%`}><i className={coral ? "coral-fill" : value >= 70 ? "g" : ""} style={{ width: `${coral ? 100 : value}%`, ...(coral ? { background: "var(--coral)" } : {}) }} /></span>;
}

function QuestionCard({ question, now, open }: { question: StoredQuestion; now: Date; open: () => void }) {
  const state = questionStatus(question, now);
  return <button type="button" className="q-card" onClick={open}>
    <span className="q-meta"><QuestionTag question={question} /><span className="q-time num">{formatStudyDate(question.updatedAt ?? question.createdAt, now)}</span></span>
    <span className="q-text">{question.sample} {question.prompt}</span>
    <span className="q-foot"><span className={`status ${state}`}>{state === "good" ? "已掌握" : state === "mid" ? "有点模糊" : "还没掌握"}</span><span className="redo">查看错题</span></span>
  </button>;
}

function OverlayHeader({ title, subtitle, review, close }: { title: string; subtitle: string; review: boolean; close: () => void }) {
  const { pendingQuestionIds } = useWrongbook();
  return <div className="ticang-route ov-head">
    <button type="button" className="back" aria-label={review ? "退出复习" : "返回"} disabled={review && pendingQuestionIds.size > 0} onClick={close}>{review ? <Cross2Icon /> : <ChevronLeftIcon />}</button>
    <div><h2>{title}</h2><div className="sub">{subtitle}</div></div>
  </div>;
}

function overlayScreen(id: string, title: string, subtitle: string, render: (flow: FlowControls) => ReactNode): FlowScreen {
  return {
    id, headerHeight: 78,
    header: (flow) => <OverlayHeader title={title} subtitle={subtitle} review={id === "today-review"} close={flow.pop} />,
    render: (flow) => <MobileScroll className="ticang-route ov-body">{render(flow)}</MobileScroll>,
  };
}

function CategoryDetail({ group, flow }: { group: LibraryGroup; flow: FlowControls }) {
  const { questions } = useWrongbook();
  const now = new Date();
  const { items, due, master } = groupData(questions, group.id, now);
  return <>
    <div className="stat-strip">{[[items.length, "题目总数", ""], [due, "待复习", "coral"], [`${master}%`, "掌握率", "green"]].map(([value, label, color]) =>
      <div className="stat-cell" key={label}><b className={`num ${color}`}>{value}</b><span>{label}</span></div>)}</div>
    {!items.length && <p className="empty-note">这个题库暂时是空的</p>}
    {items.map((q) => <QuestionCard key={q.id} question={q} now={now} open={() => flow.push(questionScreen(q))} />)}
    <div className="quick-row"><button type="button" className="quick" onClick={() => flow.push(libraryScreen(group))}><MagnifyingGlassIcon />搜索与练习</button></div>
  </>;
}

function TodaySession({ ids: initialIds, finish, practiceMode }: { ids: string[]; finish: () => void; practiceMode?: boolean }) {
  const { questions, editQuestion, showToast } = useWrongbook();
  const flow = useFlow();
  const [reason, setReason] = useState("");
  const [ids, setIds] = useState(initialIds);
  const [index, setIndex] = useState(0);
  const [answer, setAnswer] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const writing = useRef(false);
  const q = questions.find((item) => item.id === ids[index]);
  const now = new Date();
  const grade = async (mastered: boolean) => {
    if (!q || writing.current || !answer) return;
    writing.current = true;
    setBusy(true);
    setError("");
    try {
      const next = (practiceMode ? gradePractice : reviewQuestion)(q, mastered, new Date());
      if (next !== q) {
        await editQuestion(!mastered && reason ? { ...next, reason } : next);
      }
      setReason("");
      setAnswer(false);
      setIndex((n) => n + 1);
    } catch {
      const message = "自评未保存，请重试。";
      setError(message);
      showToast(message);
    } finally {
      writing.current = false;
      setBusy(false);
    }
  };
  if (!q) {
    if (practiceMode) return <div className="rev-done show"><h3>本组复习完成</h3><button className="btn-review" onClick={finish}>返回列表</button></div>;
    const { due, todayDone, todaySelfMastered } = studyMetrics(questions, now);
    if (due.length) return <div className="rev-done show">
      <h3>本轮复习结束</h3>
      <p>今天还有 {due.length} 道到期错题。</p>
      <button type="button" className="btn-review" onClick={() => {
        setIds(due.map(({ id }) => id));
        setIndex(0);
      }}>继续复习</button>
    </div>;
    return <div className="rev-done show">
      <div className="big"><CheckIcon /></div><h3>今日复习完成</h3>
      <p>{todayDone} 道全部过了一遍，其中 <b>{todaySelfMastered} 道</b>自评已掌握，{todayDone - todaySelfMastered} 道明天再出现。</p>
      <button className="secondary-button" onClick={() => flow.push(planScreen())}>复习计划 · 模拟明天</button>
      <button type="button" className="btn-review" onClick={finish}>回到首页</button>
    </div>;
  }
  return <>
    <div className="rev-progress"><span className="track"><i style={{ width: `${percent(index, ids.length)}%` }} /></span><span className="num">{index + 1} / {ids.length}</span></div>
    <div className="flash">
      <div className="q-meta">{q.sample}<QuestionTag question={q} /><span className="q-time num">已错 {wrongCount(q, now)} 次</span></div>
      {!q.image.size && <p className="q-text">{q.prompt}</p>}
      {q.image.size > 0 && <StoredImage fallback={q.prompt} image={q.image} alt="原题图片" className="review-image" />}
      {answer ? <Answer q={q} />
        : <div className="btn-answer"><button type="button" onClick={() => setAnswer(true)}>显示答案</button></div>}
    </div>
    {answer && <details className="mistakes" key={q.id}><summary>没掌握？选择错因（可跳过）{reason}</summary>
      <div className="choice-row">{reasons.map(item => <button key={item} className="choice-chip"
        aria-pressed={item === reason} onClick={() => setReason(item === reason ? "" : item)}>{item}</button>)}</div>
    </details>}
    {answer && <div className="grade-row show"><button type="button" className="grade again" disabled={busy} onClick={() => void grade(false)}>还没掌握</button>
      <button type="button" className="grade ok" disabled={busy} onClick={() => void grade(true)}>已掌握</button></div>}
    {error && <p role="alert">{error}</p>}
  </>;
}

function TodayCard({ metrics, now, review, start }: { metrics: ReturnType<typeof studyMetrics>; now: Date; review: boolean; start: () => void }) {
  const n = metrics.due.length;
  const pct = percent(metrics.todayDone, metrics.todayTotal);
  const sources = [...new Set(metrics.due.map((q) => q.target))].join("、");
  const weak = metrics.due.filter((q) => wrongCount(q, now) >= 3).length;
  return <div className="today">
    {!review && <div className="ring-wrap" aria-label="今日复习进度">
      <svg width="84" height="84" viewBox="0 0 84 84" aria-hidden="true">
        <circle className="ring-bg" cx="42" cy="42" r="36" fill="none" strokeWidth="7" />
        <circle className="ring-fg" cx="42" cy="42" r="36" fill="none" strokeWidth="7" strokeDasharray="226.2" strokeDashoffset={226.2 * (1 - pct / 100)} />
      </svg><div className="ring-label"><b className="num">{pct}%</b><small>今日进度</small></div>
    </div>}
    <div className="t-info"><h2>{review ? `今日待复习 · ${n} 道` : "今日复习"}</h2>
      <p>{n > 0 ? review ? `来自${sources}，含 ${weak} 道「总错」题。` : <>还有 <b className="num">{n} 道</b>到期错题等你巩固，做完今天就清零。</>
        : metrics.todayDone ? "今天的复习全部完成，明天见。" : "今天没有到期错题。"}</p>
      <button type="button" className="btn-review" disabled={!n} onClick={start}>开始复习 <ArrowRightIcon aria-hidden="true" /></button>
    </div>
  </div>;
}

function StudyChart({ chart, goal }: { chart: ReturnType<typeof studyMetrics>["chart"]; goal: number }) {
  const max = Math.max(1, goal, ...chart.map((d) => d.count));
  const y = (count: number) => 136 - count * 107 / max;
  return <svg className="chart num" viewBox="0 0 320 168" role="img" aria-label={chart.map((d) => `${d.label}：${d.count} 道`).join("，")}>
    <path d="M0 136H320" stroke="var(--line)" />
    {goal > 0 && <><path d={`M0 ${y(goal)}H320`} stroke="var(--accent)" opacity=".55" strokeDasharray="5 4" /><text x="319" y="17" textAnchor="end" fontSize="10" fill="var(--accent)">目标 {goal}</text></>}
    {chart.map((d, i) => {
      const height = 136 - y(d.count);
      const inside = height >= 20;
      return <g key={i}>
      <rect x={i * 45 + 10} y={y(d.count)} width="25" height={height} rx="5" fill="var(--accent)" opacity={d.today ? 1 : [.45, .65, .45, .8, .65, 1][i]} />
      {d.today && goal > d.count && <rect x={i * 45 + 10} y={y(goal)} width="25" height={136 - y(goal)} rx="5" fill="none" stroke="var(--accent)" strokeDasharray="4 3" />}
      <text x={i * 45 + 22.5} y={y(d.count) + (inside ? 14 : -5)} textAnchor="middle" fontSize="10" fontWeight="700" fill={inside ? "var(--ticang-on-accent)" : "var(--ink-2)"}>{d.count}</text>
      <text x={i * 45 + 22.5} y="155" textAnchor="middle" fontSize="10" fill="var(--ink-2)">{d.label}</text>
      </g>;
    })}
  </svg>;
}

function readProfile(): { name: string; goal: number } {
  try {
    const data = JSON.parse(localStorage.getItem("ticang.profile") ?? "{}");
    return { name: typeof data.name === "string" ? data.name : "", goal: Number.isInteger(data.goal) && data.goal > 0 && data.goal <= 500 ? Number(data.goal) : 0 };
  } catch { return { name: "", goal: 0 }; }
}

function HomeView({ flow }: { flow: FlowControls }) {
  const { bank, showToast, questions, loadError, loadState, retryQuestionLoad, toast } = useWrongbook();
  const [tab, setTab] = useState<(typeof tabs)[number]["id"]>("home");
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [expanded, setExpanded] = useState(() => localStorage.getItem("ticang.recent") === "open");
  const [profile, setProfile] = useState(readProfile);
  const [sheet, setSheet] = useState(false);
  const now = useStudyClock();
  const offline = useOfflineStatus();
  const cameraInput = useRef<HTMLInputElement>(null);
  const albumInput = useRef<HTMLInputElement>(null);
  const keyboard = useKeyboard();
  const day = calendarDay(now) / 86400000;
  const metrics = studyMetrics(questions, now);
  const groups = libraryGroupsWithCounts(questions);
  const subjects = groups.filter(({ id }) => id !== "uncategorized" && id !== "all");
  const shown = groups.filter(({ title }) => title.includes(query.trim()));
  const name = profile.name.trim() || "题仓用户";
  const avatar = Array.from(name)[0];
  const oldest = questions[questions.length - 1];
  const studyDays = oldest ? Math.max(1, (calendarDay(now) - calendarDay(new Date(oldest.createdAt))) / 86_400_000 + 1) : 0;
  const selectTab = (next: typeof tab) => {
    keyboard.hide();

    setTab(next);
  };
  const openSheet = () => {
    keyboard.hide();
    if (bank) setSheet(true);
    else flow.push(bankScreen(() => setSheet(true)));
  };
  const example = async (name: string) => {
    try {
      const res = await fetch("/examples/" + name + ".png");
      if (!res.ok) throw new Error();
      const file = new File([await res.blob()], "示例-" + name + ".png", { type: "image/png" });
      flow.push(scanScreen([file]));
    } catch { showToast("示例加载失败，请重试"); }
  };
  const selectImages = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = "";
    if (files.length) flow.push(scanScreen(files));
  };
  const openCategory = (group: LibraryGroup) => flow.push(overlayScreen("category-detail", group.title,
    group.id === "uncategorized" ? "历史题目 · 保存分类后自动返回" : "按目标与科目整理",
    (controls) => <CategoryDetail flow={controls} group={group} />));
  const start = () => {
    if (loadState !== "ready" || !metrics.due.length) return;
    const ids = metrics.due.map(({ id }) => id);
    flow.push(overlayScreen("today-review", "今日复习", "先自己想一遍，再看答案自评",
      (controls) => <TodaySession ids={ids} finish={() => { selectTab("home"); controls.pop(); }} />));
  };
  const setProfileField = (next: typeof profile) => {
    setProfile(next);
    try { localStorage.setItem("ticang.profile", JSON.stringify(next)); } catch { /* keep editable in memory */ }
  };
  const openQuestionGroup = (question: StoredQuestion) => {
    const group = questionsForGroup([question], "uncategorized").length
      ? groups.find(({ id }) => id === "uncategorized")
      : subjects.find(({ title }) => title === normalizeClassification(question.target));
    if (group) openCategory(group);
  };
  const questionCards = (items: StoredQuestion[], empty: string) => items.length
    ? items.map((q) => <QuestionCard key={q.id} question={q} now={now} open={() => openQuestionGroup(q)} />)
    : <p className="empty-note">{empty}</p>;
  return <div className="ticang" inert={flow.current.id !== "home"}>
    <input ref={cameraInput} className="scan-input" data-testid="home-camera-input" type="file" accept="image/*" capture="environment" onChange={selectImages} />
    <input ref={albumInput} className="scan-input" data-testid="home-gallery-input" type="file" accept="image/*" multiple onChange={selectImages} />
    <MobileScroll key={tab} className="views">
      <main className="view active" data-view={tab} onBlur={(event) => {
        if (event.target instanceof HTMLInputElement && !(event.relatedTarget instanceof HTMLInputElement)) keyboard.hide();
      }}>
      {loadError && <p role="alert">{loadError} <button type="button" onClick={retryQuestionLoad}>重试</button></p>}
      {loadState === "loading" && <p role="status">正在加载本地题库…</p>}
      {offline.enabled && tab === "home" && offline.status === "error" &&
        <p className="offline-banner" role="status">离线资源未就绪，请联网重试。 <button onClick={offline.retry}>重试离线准备</button></p>}
      {tab === "home" && <>
        <div className="home-head"><div><h1>{greeting(now.getHours())}，{name}</h1></div><div className="avatar" aria-hidden="true">{avatar}</div></div>
        <Quote key={day} day={day} />
        <TodayCard metrics={metrics} now={now} review={false} start={start} />
        <button type="button" className="capture" onClick={openSheet}>
          <span className="cam"><StudyIcon name="camera" /></span><span><span className="capture-title">拍照录入</span><span className="capture-description">{bank ? bank.target + " · " + bank.subject : "先选择题库与科目，保留完整原图"}</span></span><span className="go"><ChevronRightIcon /></span>
        </button>
        <div className="quick-row"><button type="button" className="quick" onClick={openSheet}><ImageIcon />相册导入</button>
          <button type="button" className="quick" onClick={() => bank ? flow.push(confirmScreen(null, "", true)) : openSheet()}><Pencil1Icon />手动录入</button></div>
        <label className="search"><MagnifyingGlassIcon /><KeyboardInput onFocus={event => event.currentTarget.scrollIntoView({ block: "center" })} aria-label="搜索题库" placeholder="搜索题库或题目关键词" value={query} onChange={(e) => setQuery(e.target.value)} /></label>
        <button className="search-toggle" onClick={() => { setSearchOpen(!(query || searchOpen)); if (query) setQuery(""); }}>
          {query || searchOpen ? "收起搜索并清空" : "筛选错题 · 组队复习"}
        </button>
        {(query || searchOpen) && <SearchResults items={questions} query={query} change={v => { setQuery(v); setSearchOpen(true); }} />}
        <div className="sec-head"><h2>我的题库</h2><span className="more num">共 {questions.length} 道</span></div>
        <div className="cat-list">{shown.map((group) => {
          const stats = groupData(questions, group.id, now);
          const pending = group.id === "uncategorized";
          return <button type="button" key={group.id} className="cat" aria-label={group.title} onClick={() => openCategory(group)}>
            <span className={`ic ${categoryColors[group.icon]}`}><StudyIcon name={group.icon} /></span>
            <span className="c-main"><span className="c-top"><span className="c-name">{group.title}</span>{pending && <span className="badge num">{stats.items.length} 待处理</span>}</span>
              <span className="c-sub num"><span>{stats.items.length} 道题</span><span className={stats.due ? "due" : ""}>{stats.due ? `待复习 ${stats.due}` : "无待复习"}</span><span>{stats.updated ? `${stats.updated}更新` : "暂无更新"}</span></span>
              <ProgressBar value={stats.master} coral={pending} /></span><ChevronRightIcon className="chev" />
          </button>;
        })}</div>
        {!shown.length && <p className="empty-note">没有找到匹配的题库</p>}
        <button className="recent" aria-expanded={expanded} onClick={() => {
          setExpanded(!expanded);
          localStorage.setItem("ticang.recent", expanded ? "closed" : "open");
        }}>最近录入 · {Math.min(3, questions.length)} <ChevronRightIcon /></button>
        <div className="recent-list" inert={!expanded}>
          <div>{questionCards(questions.slice(0, 3), "还没有录入错题")}</div>
        </div>
      </>}
      {tab === "review" && <>
        <div className="page-head"><h1>复习</h1><p>按到期时间复习，少量多次效果更好。</p></div>
        <TodayCard metrics={metrics} now={now} review start={start} />
        <div className="sec-head"><h2>复习计划</h2></div>
        <div className="cat-list">{planGroups(questions, now).map(({label, items}, i) => {
          const Icon = [ClockIcon, CalendarIcon, CheckCircledIcon][i];
          return <button key={label} className="cat plan-row" onClick={() => flow.push(planScreen())}>
            <span className="ic blue"><Icon /></span><span className="c-main">{label} · {items.length} 道</span><ChevronRightIcon /></button>;
        })}</div>
        <div className="sec-head"><h2>总错的题</h2><span className="more">错 3 次以上</span></div>
        {questionCards(metrics.weak, "暂无反复做错的题")}
      </>}
      {tab === "stats" && <>
        <div className="page-head"><h1>学习数据</h1><p>本周复习节奏和各科掌握情况。</p></div>
        <div className="kpi-row">{[[questions.length, "累计错题", `本周 +${metrics.weekAdded}`], [`${metrics.mastery}%`, "整体掌握率", metrics.masteryDelta == null ? "暂无上周数据" : `较上周 ${metrics.masteryDelta > 0 ? "+" : ""}${metrics.masteryDelta} 个百分点`], [`${metrics.streak} 天`, "连续复习", "按本地日期统计"]].map(([value, label, detail]) =>
          <div className="kpi" key={label}><b className="num">{value}</b><span>{label}</span><small className="delta num">{detail}</small></div>)}</div>
        <section className="panel"><h2>本周复习量</h2><p className="p-sub">近 7 天每日完成数{profile.goal ? ` · 目标 ${profile.goal} 道/天` : ""}</p><StudyChart chart={metrics.chart} goal={profile.goal} /></section>
        <section className="panel"><h2>各科掌握率</h2><p className="p-sub">与题库分类同步</p>
          {subjects.map((group) => {
            const master = masteryOf(questionsForGroup(questions, group.id), now);
            return <div className="subject-row" key={group.id}><span className="subject-name">{group.title}</span><ProgressBar value={master} /><b className="num">{master}%</b></div>;
          })}
        </section>
      </>}
      {tab === "me" && <>
        <div className="page-head"><h1>我的</h1></div>
        <Quote key={day} day={day} />
        <div className="profile-card"><div className="avatar">{avatar}</div><div><b>{name}</b><span>{studyDays ? `已坚持整理错题 ${studyDays} 天` : "本地个人题库"}</span></div></div>
        <div className="menu">
          {offline.enabled && <div className="offline-banner">
            <p role="status">{offline.status === "ready" ? "离线资源已就绪" : offline.status === "installing" ? "正在准备离线资源…" : "离线资源未就绪，请联网重试。"}
              {offline.size && " · " + offline.size}</p>
            {offline.status === "error" && <button onClick={offline.retry}>重试离线准备</button>}
          </div>}
          {Capacitor.getPlatform() === "android" &&
            <button className="menu-row" type="button" onClick={() => flow.push(solveSettingsScreen())}>
              <span>云解题连接 / 激活</span><ChevronRightIcon className="chev" />
            </button>}
          <button className="menu-row" type="button" onClick={() => flow.push(dataManagementScreen())}><ArchiveIcon /><span>数据管理</span><small className="val">导入、导出与清空</small><ChevronRightIcon className="chev" /></button>
          <div className="menu-row"><PersonIcon /><label>本地昵称 <KeyboardInput aria-label="本地昵称" maxLength={24} value={profile.name} onChange={(e) => setProfileField({ ...profile, name: e.target.value })} /></label></div>
          <div className="menu-row"><ClockIcon /><label>每日复习目标 <KeyboardInput aria-label="每日复习目标" type="number" min={0} max={500} value={profile.goal || ""} onChange={(e) => setProfileField({ ...profile, goal: Math.min(500, Math.max(0, Math.floor(Number(e.target.value) || 0))) })} /></label></div>
          <div className="menu-row"><span>外观</span><small className="val">跟随系统</small></div>
        </div>
      </>}
      </main>
    </MobileScroll>
    <nav className="tabbar" aria-label="底部导航">
      {tabs.map(({ id, label, icon }, i) => <Fragment key={id}>
        {i === 2 && <div className="tab-fab"><button className="fab" aria-label="拍照录入" type="button" onClick={openSheet}><StudyIcon name="camera" /></button></div>}
        <button type="button" className={`tab${tab === id ? " on" : ""}`} aria-current={tab === id ? "page" : undefined} onClick={() => selectTab(id)}><StudyIcon name={icon} /><span>{label}</span></button>
      </Fragment>)}
    </nav>
    <Dialog.Root open={sheet} onOpenChange={setSheet}>
      <Dialog.Overlay className="scrim show" />
      <Dialog.Content className="sheet show">
        <div className="grab" /><Dialog.Title asChild><h3>录入错题</h3></Dialog.Title>
        <Dialog.Description className="s-sub">本机识别 · 不上传题图</Dialog.Description>
        <Dialog.Close asChild><button className="bank-button" onClick={() => flow.push(bankScreen(() => setSheet(true)))}>{bank?.target} · {bank?.subject}　切换</button></Dialog.Close>
        <Dialog.Close asChild><button type="button" className="sheet-opt" onClick={() => cameraInput.current?.click()}><span className="ic blue"><StudyIcon name="camera" /></span><span>拍照录入<small>框选题目，离线识别</small></span></button></Dialog.Close>
        <Dialog.Close asChild><button type="button" className="sheet-opt" onClick={() => albumInput.current?.click()}><span className="ic teal"><ImageIcon /></span><span>从相册选择<small>支持一次多选批量导入</small></span></button></Dialog.Close>
        <Dialog.Close asChild><button type="button" className="sheet-opt" onClick={() => flow.push(confirmScreen(null, "", true))}><span className="ic amber"><Pencil1Icon /></span><span>手动输入<small>打字或粘贴题目文字</small></span></button></Dialog.Close>
        <div className="result-actions">
          <Dialog.Close asChild><button onClick={() => example("print")}>示例 · 印刷订正题</button></Dialog.Close>
          <Dialog.Close asChild><button onClick={() => example("formula")}>示例 · 公式题</button></Dialog.Close>
        </div>
        <Dialog.Close asChild><button className="sheet-cancel" type="button">取消</button></Dialog.Close>
      </Dialog.Content>
    </Dialog.Root>
    {toast && <div className="toast show" role="status">{toast.startsWith("已录入") && <CheckIcon />}{toast}</div>}
  </div>;
}

const homeScreen: FlowScreen = { id: "home", render: (flow) => <HomeView flow={flow} /> };

export default function Prototype() {
  const [bank, setBank] = useState(readBank);
  const chooseBank = useCallback((next: Bank) => {
    setBank(next);
    try { localStorage.setItem("ticang.bank", JSON.stringify(next)); } catch { /* session only */ }
  }, []);
  const [questions, setQuestions] = useState<StoredQuestion[]>([]);
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">("loading");
  const [loadError, setLoadError] = useState("");
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [toast, setToast] = useState("");
  const toastTimer = useRef<number | undefined>(undefined);
  const showToast = useCallback((message: string) => {
    setToast(message);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(""), 2400);
  }, []);
  useEffect(() => () => window.clearTimeout(toastTimer.current), []);
  const pendingQuestionMutations = useRef(new Set<string>());
  const [pendingQuestionIds, setPendingQuestionIds] = useState<ReadonlySet<string>>(new Set());
  const dataMutation = useRef(false);
  const [dataMutationPending, setDataMutationPending] = useState(false);

  useEffect(() => {
    let active = true;
    listQuestions().then((stored) => {
      if (active) {
        setQuestions(stored.sort((left, right) => right.createdAt.localeCompare(left.createdAt)));
        setLoadState("ready");
      }
    }).catch(() => {
      if (active) {
        setLoadError("本地题库加载失败，请重试");
        setLoadState("error");
      }
    });
    return () => { active = false; };
  }, [loadAttempt]);

  const retryQuestionLoad = useCallback(() => {
    setLoadError("");
    setLoadState("loading");
    setLoadAttempt((current) => current + 1);
  }, []);

  const beginQuestionMutation = useCallback((id: string) => {
    if (dataMutation.current || pendingQuestionMutations.current.has(id)) return false;
    pendingQuestionMutations.current.add(id);
    setPendingQuestionIds(new Set(pendingQuestionMutations.current));
    return true;
  }, []);
  const finishQuestionMutation = useCallback((id: string) => {
    pendingQuestionMutations.current.delete(id);
    setPendingQuestionIds(new Set(pendingQuestionMutations.current));
  }, []);
  const saveQuestion = useCallback(async (question: StoredQuestion) => {
    if (loadState !== "ready") throw new Error("请等待题库加载完成");
    if (!beginQuestionMutation(question.id)) throw new Error("Question mutation already pending");
    try {
      await addQuestion(question);
      setQuestions((current) => [question, ...current]);
      showToast("已录入 · " + question.target + " · 核对订正中");
      const checked = checkCorrection(question);
      if (checked.answer) {
        try {
          await updateQuestion(checked);
          setQuestions(current => current.map(item => item.id === checked.id ? checked : item));
        } catch {
          showToast("原图已保存，订正未保存，请在详情重试");
          return;
        }
      }
      showToast("已录入 · " + question.target + " · " + checked.source);
    } finally {
      finishQuestionMutation(question.id);
    }
  }, [beginQuestionMutation, finishQuestionMutation, loadState, showToast]);
  const saveGeneratedAnswer: typeof writeGeneratedAnswer = useCallback(async (question, generated, signal) => {
    if (!beginQuestionMutation(question.id)) return;
    try {
      const updated = await writeGeneratedAnswer(question, generated, signal);
      if (updated) setQuestions(current => current.map(item => item.id === updated.id ? updated : item));
      return updated;
    } finally {
      finishQuestionMutation(question.id);
    }
  }, [beginQuestionMutation, finishQuestionMutation]);
  const editQuestion = useCallback(async (question: StoredQuestion) => {
    if (!beginQuestionMutation(question.id)) throw new Error("Question mutation already pending");
    try {
      await updateQuestion(question);
      setQuestions((current) => current.map((item) => item.id === question.id ? question : item));
    } finally {
      finishQuestionMutation(question.id);
    }
  }, [beginQuestionMutation, finishQuestionMutation]);
  const removeQuestion = useCallback(async (id: string) => {
    if (!beginQuestionMutation(id)) throw new Error("Question mutation already pending");
    try {
      await deleteQuestion(id);
      setQuestions((current) => current.filter((item) => item.id !== id));
    } finally {
      finishQuestionMutation(id);
    }
  }, [beginQuestionMutation, finishQuestionMutation]);
  const beginDataMutation = useCallback(() => {
    if (dataMutation.current || pendingQuestionMutations.current.size) return false;
    dataMutation.current = true;
    setDataMutationPending(true);
    return true;
  }, []);
  const finishDataMutation = useCallback(() => {
    dataMutation.current = false;
    setDataMutationPending(false);
  }, []);
  const importQuestionBatch = useCallback(async (incoming: readonly StoredQuestion[]) => {
    if (loadState !== "ready" || !beginDataMutation()) throw new Error("请等待题库加载或正在进行的操作完成");
    try {
      const result = await importStoredQuestions(incoming);
      setQuestions((current) => [...result.added, ...current].sort((left, right) => right.createdAt.localeCompare(left.createdAt)));
      return { added: result.added.length, skipped: result.skipped };
    } finally {
      finishDataMutation();
    }
  }, [beginDataMutation, finishDataMutation, loadState]);
  const clearAllQuestions = useCallback(async () => {
    if (loadState !== "ready" || !beginDataMutation()) throw new Error("请等待题库加载或正在进行的操作完成");
    try {
      await clearStoredQuestions();
      setQuestions([]);
    } finally {
      finishDataMutation();
    }
  }, [beginDataMutation, finishDataMutation, loadState]);
  const session = useMemo(
    () => ({ bank, chooseBank, questions, loadState, loadError, toast, showToast, retryQuestionLoad, pendingQuestionIds, dataMutationPending, saveQuestion, saveGeneratedAnswer, editQuestion, removeQuestion, importQuestionBatch, clearAllQuestions }),
    [bank, chooseBank, questions, loadState, loadError, toast, showToast, retryQuestionLoad, pendingQuestionIds, dataMutationPending, saveQuestion, saveGeneratedAnswer, editQuestion, removeQuestion, importQuestionBatch, clearAllQuestions],
  );

  return (
    <WrongbookContext.Provider value={session}>
      <MotionConfig reducedMotion="user">
        <div className="ticang-theme">
          <FlowStack initial={homeScreen} />
        </div>
      </MotionConfig>
    </WrongbookContext.Provider>
  );
}
