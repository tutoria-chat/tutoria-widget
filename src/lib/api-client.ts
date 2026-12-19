/**
 * Robust API client with retry logic, timeouts, and error handling
 * Designed to handle Vercel serverless cold starts and network issues
 */

interface RetryConfig {
  maxRetries: number;
  initialDelay: number;
  maxDelay: number;
  backoffMultiplier: number;
  retryableStatuses: number[];
}

interface FetchOptions extends RequestInit {
  timeout?: number;
  retries?: number;
}

const DEFAULT_RETRY_CONFIG: RetryConfig = {
  maxRetries: 3,
  initialDelay: 1000, // 1 second
  maxDelay: 10000, // 10 seconds
  backoffMultiplier: 2,
  retryableStatuses: [408, 429, 500, 502, 503, 504], // Timeout, rate limit, server errors
};

/**
 * Sleep utility for retry delays
 */
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Chat body fields for the student's opt-in answer-style prefs — omitted
 * entirely when there are none, so a plain request looks exactly as before.
 */
function learningBody(params: { learningAdaptations?: string[]; learningNote?: string }) {
  return {
    ...(params.learningAdaptations?.length ? { learning_adaptations: params.learningAdaptations } : {}),
    ...(params.learningNote ? { learning_note: params.learningNote } : {}),
  };
}

/** Same as learningBody, for multipart requests (ids as one comma-separated field). */
function appendLearningFields(
  formData: FormData,
  params: { learningAdaptations?: string[]; learningNote?: string },
) {
  if (params.learningAdaptations?.length) formData.append('learning_adaptations', params.learningAdaptations.join(','));
  if (params.learningNote) formData.append('learning_note', params.learningNote);
}

/**
 * FastAPI `detail` as text: a string as-is, or the `code` of a structured
 * detail ({code, message}) so callers can match it (e.g. "exam_in_progress").
 */
function detailText(detail: unknown): string {
  if (typeof detail === 'string') return detail;
  if (detail && typeof detail === 'object') {
    const d = detail as { code?: unknown; message?: unknown };
    if (typeof d.code === 'string') return d.code;
    if (typeof d.message === 'string') return d.message;
  }
  return '';
}

/**
 * Calculate exponential backoff delay
 */
function getRetryDelay(attempt: number, config: RetryConfig): number {
  const delay = Math.min(
    config.initialDelay * Math.pow(config.backoffMultiplier, attempt),
    config.maxDelay
  );
  // Add jitter to prevent thundering herd
  return delay + Math.random() * 1000;
}

/**
 * Check if error is retryable
 */
function isRetryable(error: any, status?: number): boolean {
  // Network errors (no response)
  if (error instanceof TypeError && error.message.includes('fetch')) {
    return true;
  }

  // Timeout errors
  if (error?.name === 'AbortError') {
    return true;
  }

  // Server errors
  if (status && DEFAULT_RETRY_CONFIG.retryableStatuses.includes(status)) {
    return true;
  }

  return false;
}

/**
 * Enhanced fetch with timeout support
 */
async function fetchWithTimeout(
  url: string,
  options: FetchOptions = {}
): Promise<Response> {
  const { timeout = 30000, ...fetchOptions } = options;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeout);

  try {
    const response = await fetch(url, {
      ...fetchOptions,
      signal: controller.signal,
      headers: {
        'Connection': 'keep-alive',
        'Keep-Alive': 'timeout=5, max=100',
        ...fetchOptions.headers,
      },
    });

    clearTimeout(timeoutId);
    return response;
  } catch (error) {
    clearTimeout(timeoutId);
    throw error;
  }
}

/**
 * Robust API request with automatic retry logic
 */
export async function robustFetch(
  url: string,
  options: FetchOptions = {},
  retryConfig: Partial<RetryConfig> = {}
): Promise<Response> {
  const config = { ...DEFAULT_RETRY_CONFIG, ...retryConfig };
  const maxRetries = options.retries ?? config.maxRetries;

  let lastError: any;
  let lastStatus: number | undefined;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      console.log(`[API] Attempt ${attempt + 1}/${maxRetries + 1} for ${url}`);

      const response = await fetchWithTimeout(url, options);

      // Success - return response
      if (response.ok) {
        console.log(`[API] Success on attempt ${attempt + 1}`);
        return response;
      }

      // Check if we should retry based on status
      lastStatus = response.status;
      if (response.status === 429) {
        // A coded 429 is a quota (daily/monthly message limit, staff test limit):
        // retrying cannot help, hand it back at once.
        const body = await response.clone().text().catch(() => '');
        if (/"code"\s*:/.test(body)) return response;
      }
      if (!isRetryable(null, response.status) || attempt === maxRetries) {
        // Non-retryable status, or retries exhausted: hand the response back so
        // callers can read the body (e.g. localized 429 quota messages).
        console.warn(`[API] Returning non-ok response (status ${response.status})`);
        return response;
      }

      console.warn(`[API] Retryable status ${response.status}, will retry`);
      lastError = new Error(`HTTP ${response.status}: ${response.statusText}`);

    } catch (error: any) {
      lastError = error;
      console.error(`[API] Attempt ${attempt + 1} failed:`, error.message);

      // Don't retry if not retryable
      if (!isRetryable(error, lastStatus)) {
        console.error(`[API] Non-retryable error, throwing immediately`);
        throw error;
      }
    }

    // If we have more attempts, wait before retrying
    if (attempt < maxRetries) {
      const delay = getRetryDelay(attempt, config);
      console.log(`[API] Waiting ${Math.round(delay)}ms before retry ${attempt + 2}`);
      await sleep(delay);
    }
  }

  // All retries exhausted
  console.error(`[API] All ${maxRetries + 1} attempts failed`);
  throw lastError || new Error('Request failed after all retries');
}

/**
 * API client for widget endpoints
 */
export interface SessionStudent {
  id: number;
  name: string;
  first_name: string;
  language_preference: string;
  theme_preference: string;
}

export interface WidgetSession {
  session_token: string;
  student: SessionStudent;
  default_module_id: number;
  university_id: number;
  university_name: string;
  /** True when a staff member (professor/gestor/tutor) is testing the widget. */
  is_staff?: boolean;
}

export interface TestModeUsage {
  used: number;
  limit: number;
  remaining: number;
  resets_on: string;
}

export interface ProfessorContext {
  agent_name: string;
  custom_agent: boolean;
  language: string;
  university_name: string;
  courses: Array<{ id: number; name: string; code: string; modules: Array<{ id: number; name: string }> }>;
  test_mode: TestModeUsage;
}

export interface SessionModule {
  id: number;
  name: string;
  description?: string | null;
  semester?: number | null;
  year?: number | null;
  tutor_language: string;
}

export interface SessionCourse {
  id: number;
  name: string;
  code: string;
  modules: SessionModule[];
}

export interface StudyPlanTask {
  description: string;
  duration_min?: number;
  module_id?: number;
}

export interface StudyPlanDay {
  date: string;
  title: string;
  focus: string;
  tasks: StudyPlanTask[];
}

export interface StudyPlanDto {
  id: number;
  course_id: number;
  course_name?: string;
  week_start: string | null;
  style: string;
  overview: string;
  days: StudyPlanDay[];
  weak_concepts: Array<{ concept: string; success_rate: number; attempts: number }>;
  language: string;
  daily_reminder_opt_in: boolean;
  created_at: string | null;
}

export interface UpcomingEvent {
  id: number;
  title: string;
  event_type: string;
  course_id: number;
  course_name: string;
  starts_at: string;
  date: string;
  days_until: number;
}

export interface HomeData {
  student: { id: number; first_name: string };
  today: string;
  today_tasks: Array<{
    plan_id: number;
    course_id: number;
    course_name: string;
    title: string;
    focus: string;
    tasks: StudyPlanTask[];
  }>;
  upcoming_events: UpcomingEvent[];
  week_plans: Array<{
    plan_id: number;
    course_id: number;
    course_name: string;
    style: string;
    daily_reminder_opt_in: boolean;
  }>;
  recent_quizzes: Array<{
    quiz_id: number;
    module_id: number;
    date: string;
    correct: number;
    total: number;
  }>;
}

export interface FlashcardDto {
  id: number;
  front: string;
  back: string;
  concept?: string | null;
  difficulty: string;
}

export interface FlashcardsResponse {
  status: 'ready' | 'generating' | 'none';
  total: number;
  cards: FlashcardDto[];
}

export interface DueFlashcard extends FlashcardDto {
  is_new: boolean;
}

export interface DueFlashcardsResponse {
  total_due: number;
  new_count: number;
  cards: DueFlashcard[];
}

export type ReviewGrade = 'again' | 'hard' | 'good' | 'easy';

export type EnemArea = 'linguagens' | 'matematica' | 'natureza' | 'humanas';

export interface EnemQuestion {
  id: number;
  statement: string;
  supporting_text?: string | null;
  has_image?: boolean;
  options: string[];
  correct_index: number;
  explanation?: string | null;
  difficulty: string;
}

export interface EnemQuestionsResponse {
  status: 'ready' | 'generating' | 'none';
  area: EnemArea;
  total: number;
  questions: EnemQuestion[];
}

export interface EnemSubmitResult {
  area: EnemArea;
  score: number;
  total: number;
  results: Array<{ question_id: number; correct: boolean; correct_index: number; explanation?: string | null }>;
  reward: GamificationReward;
}

export interface GamificationReward {
  xp_gained: number;
  total_xp: number;
  level: number;
  tier: string;
  leveled_up: boolean;
  streak: number;
  new_badges: string[];
}

export interface GamificationData {
  total_xp: number;
  level: number;
  tier: string;
  level_xp: number;
  level_xp_needed: number;
  next_level: number;
  streak: number;
  longest_streak: number;
  badges: Array<{ key: string; earned_at: string | null }>;
  title: { tier: string; course_id: number; course_name: string; course_xp: number } | null;
  displayed_title?: TitleDescriptor | null;
}

export interface TitleDescriptor {
  key: string;
  type: 'track' | 'global' | 'hidden' | 'champion';
  track?: string;
  tier?: string;
  label?: string | null;
}

export interface TitleDto {
  key: string;
  type: 'track' | 'global' | 'hidden' | 'champion';
  track?: string;
  tier?: string;
  threshold?: number;
  progress?: number;
  metric?: string;
  label?: string | null;
  earned: boolean;
  hidden: boolean;
}

export interface TitlesResponse {
  displayed: string | null;
  titles: TitleDto[];
}

export interface EvolutionWeek {
  week_start: string;
  xp: number;
  activities: number;
}

export interface ProgressEvolution {
  weeks: EvolutionWeek[];
  comparison: {
    this_week: { xp: number; activities: number };
    last_week: { xp: number; activities: number };
    xp_delta: number;
    activities_delta: number;
  };
  by_course: Array<{ course_id: number; course_name: string; xp: number }>;
}

export interface GoalDto {
  id: number;
  metric: string;
  target: number;
  progress: number;
  completed: boolean;
  course_id: number | null;
  course_name: string | null;
  created_at: string | null;
}

export interface ChallengeDto {
  key: string;
  target: number;
  progress: number;
  xp: number;
  status: 'in_progress' | 'claimable' | 'claimed';
}

export interface LeaderboardEntry {
  rank: number;
  name: string;
  xp: number;
  is_me: boolean;
}

export interface LeaderboardData {
  course_id: number;
  course_name: string;
  entries: LeaderboardEntry[];
  my_rank: number | null;
  my_xp: number;
  total_ranked: number;
}

export interface DirectLoginResponse {
  status: 'ok' | 'first_access' | 'choose_university';
  session?: WidgetSession | null;
  universities: Array<{ id: number; name: string }>;
}

export interface SessionContext {
  student: SessionStudent;
  default_module_id: number;
  courses: SessionCourse[];
  features: {
    chat: boolean;
    files: boolean;
    quizzes: boolean;
    assignments: boolean;
    /** Provas (graded exams) — university has the module contracted. */
    exams?: boolean;
  };
}

// ─── Provas (graded exams) ───────────────────────────────────────────────

export type ExamStatus = 'upcoming' | 'open' | 'closed';

export interface ExamListItem {
  id: number;
  title: string;
  instructions: string | null;
  status: ExamStatus;
  opens_at: string | null;
  closes_at: string | null;
  time_limit_minutes: number | null;
  max_attempts: number;
  attempts_used: number;
  question_count: number;
  total_points: number;
  active_attempt: { id: number; deadline_at: string | null; remaining_seconds: number | null } | null;
  last_submitted_at: string | null;
  can_start: boolean;
  /** Latest attempt whose grade the teacher released; null until then. */
  result?: ExamReleasedResult | null;
  /** A finished attempt (newer than `result`, if any) whose grade isn't released yet. */
  awaiting_review?: boolean;
  /** Contestations of the latest attempt that has any; null when there are none. */
  appeals?: ExamAppealsSummary | null;
}

/** Per-exam contestation summary on the exam list. */
export interface ExamAppealsSummary {
  attempt_id: number;
  total: number;
  answered: number;
  last_answered_at: string | null;
  /**
   * The professor reopened that correction: its grade is hidden right now, so `result`
   * may be null or point to an older attempt. Read the replies via the appeals endpoint.
   */
  reopened: boolean;
}

/** The student's contestations of one attempt, available even while its correction is reopened. */
export interface ExamAttemptAppeals {
  exam_id: number;
  exam_title: string;
  attempt_id: number;
  attempt_number: number;
  /** False while the professor has the correction reopened (grade hidden). */
  released: boolean;
  appeals: ExamGradeAppeal[];
}

export interface ExamReleasedResult {
  attempt_id: number;
  attempt_number: number;
  score: number;
  max_score: number;
  released_at: string;
}

/** Released correction of the student's own attempt. Never carries the answer key. */
export interface ExamAttemptResult {
  exam_id: number;
  exam_title: string;
  attempt_number: number;
  score: number;
  max_score: number;
  released_at: string;
  /** General comment from the teacher. */
  comment: string | null;
  questions: Array<{
    position: number;
    type: 'multiple_choice' | 'open';
    text: string;
    points: number;
    earned: number | null;
    comment: string | null;
    your_answer: { option_text: string | null; text: string | null } | null;
  }>;
  /** The student's contestations of this correction (general ones have question_position null). */
  appeals?: ExamGradeAppeal[];
  /** True when an AI assistant helped prepare the correction (the professor decided every grade). */
  assistant_used?: boolean;
  /** Server-written notice to show when `assistant_used` (pt-BR); null → use the widget's own text. */
  assistant_notice?: string | null;
}

/** A student's contestation of a released correction; the professor answers it in the dashboard. */
export interface ExamGradeAppeal {
  id: number;
  /** Question it refers to; null = the correction as a whole. */
  question_position: number | null;
  message: string;
  status: 'open' | 'answered';
  response: string | null;
  created_at: string;
  responded_at: string | null;
}

export interface ExamListResponse {
  server_time: string;
  exams: ExamListItem[];
}

export interface ExamQuestionPayload {
  id: number;
  number: number;
  type: 'multiple_choice' | 'open';
  text: string;
  points: number;
  /** Display order; `index` is the ORIGINAL option index (what the server stores). */
  options: Array<{ index: number; text: string }> | null;
  answer: { selected_option_index: number | null; text: string | null } | null;
}

export interface ExamAttemptPayload {
  attempt_id: number | null;
  attempt_number: number | null;
  deadline_at: string | null;
  remaining_seconds: number | null;
  server_time: string;
  session_nonce: string | null;
  /** Staff preview: read-only, no attempt row, every write is refused. */
  preview: boolean;
  exam: { id: number; title: string; instructions: string | null; total_points: number };
  questions: ExamQuestionPayload[];
}

export type ExamIntegrityEventType =
  | 'left_page'
  | 'paste'
  | 'copy_blocked'
  | 'context_menu_blocked'
  | 'keyless_input'
  | 'fullscreen_exit'
  | 'ai_extension';

export interface ExamIntegrityEvent {
  type: ExamIntegrityEventType;
  question_id?: number;
  chars?: number;
  duration_ms?: number;
  detail?: string;
  occurred_at: string;
}

/**
 * Error from an exam endpoint, keeping the HTTP status and the server's
 * `detail.code` (invalid_pin, pin_locked, session_moved, …). status 0 = the
 * request never reached the server (offline, timeout).
 */
export class ExamApiError extends Error {
  status: number;
  code: string | null;
  detail: Record<string, any>;

  constructor(status: number, code: string | null, detail: Record<string, any>, message?: string) {
    super(message || code || `Request failed: ${status}`);
    this.name = 'ExamApiError';
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

/**
 * True when a request was refused because the student is in the middle of a
 * Prova (423 exam_in_progress: the tutor, quizzes, flashcards and files pause).
 */
export function isExamInProgressError(error: unknown): boolean {
  if (error instanceof ExamApiError) return error.code === 'exam_in_progress';
  const message = error instanceof Error ? error.message : String(error ?? '');
  return message.includes('exam_in_progress') || /\b423\b/.test(message);
}

/**
 * The institution's chat limits (429 with a code in the body): `daily_limit` (per
 * student per day) or `monthly_message_limit` (per student, or the institution's shared
 * monthly pool when scope is "institution"). Retrying cannot help, so they are never retried.
 */
export class ChatLimitError extends Error {
  constructor(
    public code: 'daily_limit' | 'monthly_message_limit',
    public scope?: 'student' | 'institution',
    public limit?: number,
    public renewsAt?: string,
  ) {
    super(`CHAT_LIMIT:${code}`);
    this.name = 'ChatLimitError';
  }
}

export function chatLimitFromBody(text: string): ChatLimitError | null {
  try {
    const body = JSON.parse(text);
    const d = body?.detail ?? body;
    if (d?.code === 'daily_limit' || d?.code === 'monthly_message_limit') {
      return new ChatLimitError(
        d.code,
        d.scope === 'institution' ? 'institution' : d.code === 'monthly_message_limit' ? 'student' : undefined,
        typeof d.limit === 'number' ? d.limit : undefined,
        typeof d.renews_at === 'string' ? d.renews_at : undefined,
      );
    }
  } catch {
    /* not JSON */
  }
  return null;
}

export class WidgetAPIClient {
  private baseUrl: string;
  private sessionToken: string | null = null;

  constructor(baseUrl?: string) {
    // Fallback chain for API URL
    this.baseUrl =
      baseUrl ||
      import.meta.env.PUBLIC_API_BASE_URL ||
      (typeof window !== 'undefined' && (window as any).TUTORIA_API_URL) ||
      'https://tutoria-api-dev.orangesmoke-8addc8f4.eastus2.azurecontainerapps.io';

    console.log('[API Client] Initialized with base URL:', this.baseUrl);
  }

  /** Attach the widget session JWT to subsequent requests (companion mode). */
  setSessionToken(token: string | null) {
    this.sessionToken = token;
  }

  /** Authorization header for the widget session, when one is active. */
  private sessionHeaders(): Record<string, string> {
    return this.sessionToken ? { Authorization: `Bearer ${this.sessionToken}` } : {};
  }

  /** Append &module_id= when targeting a non-default module. */
  private moduleParam(moduleId?: number | null): string {
    return moduleId ? `&module_id=${moduleId}` : '';
  }

  /**
   * Open a widget session: verify matricula against the module token's course.
   * On success the session token is stored on the client for subsequent calls.
   */
  async createSession(moduleToken: string, matricula: string, password?: string): Promise<WidgetSession> {
    const url = `${this.baseUrl}/api/widget/session?module_token=${encodeURIComponent(moduleToken)}`;
    const response = await robustFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // Password is only sent (and only required) when the matricula belongs to
      // staff testing the widget; students verify with matricula alone.
      body: JSON.stringify(password ? { matricula, password } : { matricula }),
      timeout: 15000,
      retries: 2,
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => '');
      let detail = '';
      try { detail = JSON.parse(errorText).detail || ''; } catch { /* ignore */ }
      if (response.status === 401) {
        throw new Error(detail || 'MATRICULA_NOT_FOUND');
      }
      throw new Error(detail || `Session failed: ${response.status}`);
    }

    const session: WidgetSession = await response.json();
    this.setSessionToken(session.session_token);
    return session;
  }

  /**
   * Direct (tokenless) login: matricula + email + password.
   * On status "ok" the session token is stored for subsequent calls.
   */
  async directLogin(payload: {
    email: string;
    matricula: string;
    password?: string;
    university_id?: number;
  }): Promise<DirectLoginResponse> {
    const response = await robustFetch(`${this.baseUrl}/api/widget/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      timeout: 15000,
      retries: 1,
    });
    if (!response.ok) {
      const errorText = await response.text().catch(() => '');
      let detail = '';
      try { detail = JSON.parse(errorText).detail || ''; } catch { /* ignore */ }
      if (response.status === 401) throw new Error(detail || 'INVALID_CREDENTIALS');
      throw new Error(detail || `Login failed: ${response.status}`);
    }
    const result: DirectLoginResponse = await response.json();
    if (result.status === 'ok' && result.session) {
      this.setSessionToken(result.session.session_token);
    }
    return result;
  }

  /** First-access password creation; logs the student in on success. */
  async setFirstPassword(payload: {
    email: string;
    matricula: string;
    password: string;
    university_id?: number;
  }): Promise<DirectLoginResponse> {
    const response = await robustFetch(`${this.baseUrl}/api/widget/login/set-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      timeout: 15000,
      retries: 1,
    });
    if (!response.ok) {
      const errorText = await response.text().catch(() => '');
      let detail = '';
      try { detail = JSON.parse(errorText).detail || ''; } catch { /* ignore */ }
      throw new Error(detail || `Set password failed: ${response.status}`);
    }
    const result: DirectLoginResponse = await response.json();
    if (result.status === 'ok' && result.session) {
      this.setSessionToken(result.session.session_token);
    }
    return result;
  }

  /** Change (or set) the student's password — the only editable profile field. */
  async changePassword(currentPassword: string | null, newPassword: string): Promise<void> {
    const response = await robustFetch(`${this.baseUrl}/api/widget/me/password`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...this.sessionHeaders() },
      body: JSON.stringify({
        current_password: currentPassword || null,
        new_password: newPassword,
      }),
      timeout: 15000,
      retries: 0,
    });
    if (!response.ok) {
      const errorText = await response.text().catch(() => '');
      let detail = '';
      try { detail = JSON.parse(errorText).detail || ''; } catch { /* ignore */ }
      if (response.status === 401) throw new Error(detail || 'WRONG_CURRENT_PASSWORD');
      throw new Error(detail || `Password change failed: ${response.status}`);
    }
  }

  // ─── Study plans, home & flashcards ─────────────────────────────────────

  private async sessionJson<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
    const response = await robustFetch(`${this.baseUrl}${path}`, {
      method: init?.method || 'GET',
      headers: { 'Content-Type': 'application/json', ...this.sessionHeaders() },
      body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
      timeout: 60000, // plan generation can take a while
      retries: 0,
    });
    if (!response.ok) {
      const errorText = await response.text().catch(() => '');
      let detail = '';
      try { detail = JSON.parse(errorText).detail || ''; } catch { /* ignore */ }
      if (response.status === 401) throw new Error('SESSION_EXPIRED');
      if (response.status === 409) throw new Error(detail || 'QUOTA_REACHED');
      throw new Error(detail || `Request failed: ${response.status}`);
    }
    return response.json();
  }

  async createStudyPlan(body: {
    course_id: number;
    style: string;
    preferences?: string;
    daily_reminder: boolean;
    language?: string;
  }): Promise<StudyPlanDto> {
    return this.sessionJson('/api/widget/study-plans', { method: 'POST', body });
  }

  async getStudyPlans(courseId?: number): Promise<{ week_start: string; plans: StudyPlanDto[] }> {
    const query = courseId ? `?course_id=${courseId}` : '';
    return this.sessionJson(`/api/widget/study-plans${query}`);
  }

  async updatePlanReminder(planId: number, optIn: boolean): Promise<void> {
    await this.sessionJson(`/api/widget/study-plans/${planId}/reminder`, {
      method: 'PATCH',
      body: { opt_in: optIn },
    });
  }

  async getHome(): Promise<HomeData> {
    return this.sessionJson('/api/widget/home');
  }

  async getGamification(courseId?: number): Promise<GamificationData> {
    const query = courseId ? `?course_id=${courseId}` : '';
    return this.sessionJson(`/api/widget/gamification${query}`);
  }

  async getLeaderboard(courseId: number, limit = 10): Promise<LeaderboardData> {
    return this.sessionJson(`/api/widget/leaderboard?course_id=${courseId}&limit=${limit}`);
  }

  async getInstitutionLeaderboard(limit = 20): Promise<Omit<LeaderboardData, 'course_id' | 'course_name'>> {
    return this.sessionJson(`/api/widget/leaderboard/institution?limit=${limit}`);
  }

  async getTitles(): Promise<TitlesResponse> {
    return this.sessionJson('/api/widget/titles');
  }

  async equipTitle(key: string | null): Promise<{ displayed: string | null }> {
    return this.sessionJson('/api/widget/titles/equip', { method: 'POST', body: { key } });
  }

  async getChallenges(): Promise<{ challenges: ChallengeDto[] }> {
    return this.sessionJson('/api/widget/challenges');
  }

  async getEnemQuestions(area: EnemArea, count = 10): Promise<EnemQuestionsResponse> {
    return this.sessionJson(`/api/widget/enem/questions?area=${area}&count=${count}`);
  }

  async generateEnem(area: EnemArea): Promise<{ status: string }> {
    return this.sessionJson(`/api/widget/enem/generate?area=${area}`, { method: 'POST' });
  }

  async submitEnem(area: EnemArea, answers: Array<{ question_id: number; selected_index: number }>): Promise<EnemSubmitResult> {
    return this.sessionJson('/api/widget/enem/submit', { method: 'POST', body: { area, answers } });
  }

  async getProgressEvolution(): Promise<ProgressEvolution> {
    return this.sessionJson('/api/widget/progress/evolution');
  }

  async getGoals(): Promise<{ goals: GoalDto[] }> {
    return this.sessionJson('/api/widget/goals');
  }

  async createGoal(metric: string, target: number, courseId?: number): Promise<GoalDto> {
    return this.sessionJson('/api/widget/goals', {
      method: 'POST',
      body: { metric, target, course_id: courseId },
    });
  }

  async deleteGoal(goalId: number): Promise<void> {
    await this.sessionJson(`/api/widget/goals/${goalId}`, { method: 'DELETE' });
  }

  async claimChallenge(key: string): Promise<{ status: string; reward: GamificationReward | null }> {
    return this.sessionJson(`/api/widget/challenges/${encodeURIComponent(key)}/claim`, { method: 'POST' });
  }

  async reportFlashcardsReviewed(moduleToken: string, moduleId?: number): Promise<{ reward: GamificationReward }> {
    const url = `${this.baseUrl}/api/widget/flashcards/reviewed?module_token=${encodeURIComponent(moduleToken)}${this.moduleParam(moduleId)}`;
    const response = await robustFetch(url, {
      method: 'POST',
      headers: this.sessionHeaders(),
      timeout: 15000,
      retries: 0,
    });
    if (!response.ok) throw new Error(`Failed to report review: ${response.status}`);
    return response.json();
  }

  async getFlashcards(moduleToken: string, moduleId?: number, count = 12): Promise<FlashcardsResponse> {
    const url = `${this.baseUrl}/api/widget/flashcards?module_token=${encodeURIComponent(moduleToken)}${this.moduleParam(moduleId)}&count=${count}`;
    const response = await robustFetch(url, {
      method: 'GET',
      headers: this.sessionHeaders(),
      timeout: 15000,
      retries: 1,
    });
    if (!response.ok) throw new Error(`Failed to load flashcards: ${response.status}`);
    return response.json();
  }

  async getDueFlashcards(moduleToken: string, moduleId?: number, limit = 20): Promise<DueFlashcardsResponse> {
    const url = `${this.baseUrl}/api/widget/flashcards/due?module_token=${encodeURIComponent(moduleToken)}${this.moduleParam(moduleId)}&limit=${limit}`;
    const response = await robustFetch(url, { method: 'GET', headers: this.sessionHeaders(), timeout: 15000, retries: 1 });
    if (!response.ok) throw new Error(`Failed to load due cards: ${response.status}`);
    return response.json();
  }

  async getDueCount(moduleToken: string, moduleId?: number): Promise<{ due: number }> {
    const url = `${this.baseUrl}/api/widget/flashcards/due-count?module_token=${encodeURIComponent(moduleToken)}${this.moduleParam(moduleId)}`;
    const response = await robustFetch(url, { method: 'GET', headers: this.sessionHeaders(), timeout: 15000, retries: 1 });
    if (!response.ok) throw new Error(`Failed to load due count: ${response.status}`);
    return response.json();
  }

  async reviewFlashcard(flashcardId: number, grade: ReviewGrade): Promise<{ interval_days: number; due_at: string; reward: GamificationReward }> {
    return this.sessionJson(`/api/widget/flashcards/${flashcardId}/review`, { method: 'POST', body: { grade } });
  }

  async generateFlashcards(moduleToken: string, moduleId?: number): Promise<{ status: string }> {
    const url = `${this.baseUrl}/api/widget/flashcards/generate?module_token=${encodeURIComponent(moduleToken)}${this.moduleParam(moduleId)}`;
    const response = await robustFetch(url, {
      method: 'POST',
      headers: this.sessionHeaders(),
      timeout: 15000,
      retries: 0,
    });
    if (!response.ok) throw new Error(`Failed to start generation: ${response.status}`);
    return response.json();
  }

  /**
   * Fetch the student's enrolled courses/modules and the side-panel feature flags.
   */
  async getSessionContext(moduleToken: string): Promise<SessionContext> {
    const url = `${this.baseUrl}/api/widget/session/context?module_token=${encodeURIComponent(moduleToken)}`;
    const response = await robustFetch(url, {
      method: 'GET',
      headers: this.sessionHeaders(),
      timeout: 15000,
      retries: 2,
    });
    if (!response.ok) {
      if (response.status === 401) throw new Error('SESSION_EXPIRED');
      throw new Error(`Failed to load session context: ${response.status}`);
    }
    return response.json();
  }

  /** Sliding session renewal. Returns the refreshed session payload. */
  async refreshSession(): Promise<WidgetSession> {
    const url = `${this.baseUrl}/api/widget/session/refresh`;
    const response = await robustFetch(url, {
      method: 'POST',
      headers: this.sessionHeaders(),
      timeout: 15000,
      retries: 1,
    });
    if (!response.ok) throw new Error('SESSION_EXPIRED');
    const session: WidgetSession = await response.json();
    this.setSessionToken(session.session_token);
    return session;
  }

  /** Update the verified student's UI preferences. */
  async updatePreferences(prefs: { language?: string; theme?: string }): Promise<SessionStudent> {
    const url = `${this.baseUrl}/api/widget/me/preferences`;
    const response = await robustFetch(url, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...this.sessionHeaders() },
      body: JSON.stringify(prefs),
      timeout: 15000,
      retries: 1,
    });
    if (!response.ok) {
      if (response.status === 401) throw new Error('SESSION_EXPIRED');
      throw new Error(`Failed to update preferences: ${response.status}`);
    }
    return response.json();
  }

  /** List the student's past conversations for a module (90-day window). */
  async getConversations(moduleToken: string, moduleId?: number): Promise<{
    conversations: Array<{
      conversation_id: string;
      preview: string;
      last_message_at: number;
      message_count: number;
    }>;
  }> {
    const url = `${this.baseUrl}/api/widget/conversations?module_token=${encodeURIComponent(moduleToken)}${this.moduleParam(moduleId)}`;
    const response = await robustFetch(url, {
      method: 'GET',
      headers: this.sessionHeaders(),
      timeout: 15000,
      retries: 1,
    });
    if (!response.ok) throw new Error(`Failed to load conversations: ${response.status}`);
    return response.json();
  }

  /** Restore a past conversation's messages (ownership enforced server-side). */
  async getConversationMessages(moduleToken: string, conversationId: string): Promise<{
    conversation_id: string;
    module_id: number | null;
    messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  }> {
    const url = `${this.baseUrl}/api/widget/conversations/${encodeURIComponent(conversationId)}/messages?module_token=${encodeURIComponent(moduleToken)}`;
    const response = await robustFetch(url, {
      method: 'GET',
      headers: this.sessionHeaders(),
      timeout: 15000,
      retries: 1,
    });
    if (!response.ok) throw new Error(`Failed to load conversation: ${response.status}`);
    return response.json();
  }

  /**
   * Fetch module information
   */
  async getModuleInfo(moduleToken: string, moduleId?: number): Promise<any> {
    const url = `${this.baseUrl}/api/widget/info?module_token=${encodeURIComponent(moduleToken)}${this.moduleParam(moduleId)}`;

    try {
      const response = await robustFetch(url, {
        method: 'GET',
        headers: this.sessionHeaders(),
        timeout: 15000, // 15 seconds for info requests
        retries: 2, // 2 retries for metadata
      });

      if (!response.ok) {
        const errorText = await response.text().catch(() => 'Unknown error');
        if (response.status === 404) {
          throw new Error('MODULE_NOT_AVAILABLE');
        }
        throw new Error(`Failed to fetch module info: ${response.status} - ${errorText}`);
      }

      return await response.json();
    } catch (error: any) {
      if (error.message === 'MODULE_NOT_AVAILABLE') throw error;
      console.error('[API] getModuleInfo failed:', error);
      throw new Error(`Unable to load module information: ${error.message}`);
    }
  }

  /**
   * Fetch module files
   */
  async getModuleFiles(moduleToken: string, moduleId?: number): Promise<any[]> {
    const url = `${this.baseUrl}/api/widget/files?module_token=${encodeURIComponent(moduleToken)}${this.moduleParam(moduleId)}`;

    try {
      const response = await robustFetch(url, {
        method: 'GET',
        headers: this.sessionHeaders(),
        timeout: 15000,
        retries: 2,
      });

      if (!response.ok) {
        const errorText = await response.text().catch(() => 'Unknown error');
        throw new Error(`Failed to fetch files: ${response.status} - ${errorText}`);
      }

      return await response.json();
    } catch (error: any) {
      console.error('[API] getModuleFiles failed:', error);
      throw new Error(`Unable to load module files: ${error.message}`);
    }
  }

  /**
   * Send chat message (student mode)
   */
  async sendChatMessage(params: {
    moduleToken: string;
    message: string;
    studentId?: string;
    conversationId?: string | null;
    moduleId?: number | null;
    verificationToken?: string;
    authToken?: string;
    /** Opt-in answer-style prefs (never a condition) — see lib/learningProfile. */
    learningAdaptations?: string[];
    learningNote?: string;
  }): Promise<any> {
    const url = `${this.baseUrl}/api/widget/chat?module_token=${encodeURIComponent(params.moduleToken)}`;

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...this.sessionHeaders(),
    };
    if (params.authToken) {
      headers['Authorization'] = `Bearer ${params.authToken}`;
    }

    try {
      const response = await robustFetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          message: params.message,
          student_id: params.studentId,
          conversation_id: params.conversationId,
          module_id: params.moduleId ?? null,
          verification_token: params.verificationToken,
          ...learningBody(params),
        }),
        timeout: 60000, // 60 seconds for AI responses
        retries: 3, // 3 retries for chat (most critical)
      });

      if (!response.ok) {
        const errorText = await response.text().catch(() => 'Unknown error');

        // Provide user-friendly error messages
        if (response.status === 401) {
          throw new Error('Invalid or expired access token. Please refresh the page.');
        }
        if (response.status === 403) {
          // 403 may be verification-related (expired HMAC token, not enrolled, etc.)
          throw new Error(`Verification expired: ${errorText}`);
        }
        if (response.status === 429) {
          const limitError = chatLimitFromBody(errorText);
          if (limitError) throw limitError;
          if (errorText.includes('staff_test_limit')) throw new Error('STAFF_TEST_LIMIT');
          throw new Error('Too many requests. Please wait a moment and try again.');
        }

        throw new Error(`Chat request failed: ${response.status} - ${errorText}`);
      }

      const data = await response.json();

      if (!data?.response) {
        throw new Error('Invalid response from server');
      }

      return data;
    } catch (error: any) {
      console.error('[API] sendChatMessage failed:', error);

      // Re-throw with user-friendly message
      if (error.message.includes('fetch')) {
        throw new Error('Network error. Please check your connection and try again.');
      }
      if (error.name === 'AbortError') {
        throw new Error('Request timed out. The server may be slow. Please try again.');
      }

      throw error;
    }
  }

  /**
   * Send chat message with streaming (student mode)
   * Returns an async generator that yields response chunks
   */
  async *sendChatMessageStream(params: {
    moduleToken: string;
    message: string;
    studentId?: string;
    conversationId?: string | null;
    moduleId?: number | null;
    verificationToken?: string;
    authToken?: string;
    /** Opt-in answer-style prefs (never a condition) — see lib/learningProfile. */
    learningAdaptations?: string[];
    learningNote?: string;
  }): AsyncGenerator<{ type: 'chunk' | 'done' | 'error' | 'connected' | 'formatted'; content?: string; conversationId?: string; error?: string }, void, unknown> {
    const url = `${this.baseUrl}/api/widget/chat/stream?module_token=${encodeURIComponent(params.moduleToken)}`;

    // Use AbortController with 120s timeout for streaming requests
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 120000);

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...this.sessionHeaders(),
    };
    if (params.authToken) {
      headers['Authorization'] = `Bearer ${params.authToken}`;
    }

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          message: params.message,
          student_id: params.studentId,
          conversation_id: params.conversationId,
          module_id: params.moduleId ?? null,
          verification_token: params.verificationToken,
          ...learningBody(params),
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errorText = await response.text().catch(() => 'Unknown error');

        // Provide user-friendly error messages
        if (response.status === 401) {
          throw new Error('Invalid or expired access token. Please refresh the page.');
        }
        if (response.status === 403) {
          // 403 may be verification-related (expired HMAC token, not enrolled, etc.)
          throw new Error(`Verification expired: ${errorText}`);
        }
        if (response.status === 429) {
          const limitError = chatLimitFromBody(errorText);
          if (limitError) throw limitError;
          if (errorText.includes('staff_test_limit')) throw new Error('STAFF_TEST_LIMIT');
          throw new Error('Too many requests. Please wait a moment and try again.');
        }
        if (response.status === 501) {
          throw new Error('Streaming is not enabled on the server. Please try again.');
        }

        throw new Error(`Chat request failed: ${response.status} - ${errorText}`);
      }

      if (!response.body) {
        throw new Error('No response body received');
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      try {
        while (true) {
          const { done, value } = await reader.read();

          if (done) {
            break;
          }

          // Decode the chunk and add to buffer
          buffer += decoder.decode(value, { stream: true });

          // Process complete SSE messages (split by double newline)
          const messages = buffer.split('\n\n');
          buffer = messages.pop() || ''; // Keep incomplete message in buffer

          for (const message of messages) {
            if (!message.trim()) continue;

            // Parse SSE format: "data: {...}"
            const lines = message.split('\n');
            for (const line of lines) {
              if (line.startsWith('data: ')) {
                try {
                  const data = JSON.parse(line.substring(6));

                  if (data.event === 'connected') {
                    yield { type: 'connected' };
                  } else if (data.chunk) {
                    yield { type: 'chunk', content: data.chunk };
                  } else if (data.event === 'formatted') {
                    yield { type: 'formatted', content: data.text };
                  } else if (data.event === 'done') {
                    yield { type: 'done', conversationId: data.conversation_id };
                  } else if (data.event === 'error') {
                    yield { type: 'error', error: data.message };
                  }
                } catch (parseError) {
                  console.error('[API] Failed to parse SSE message:', line, parseError);
                }
              }
            }
          }
        }
      } finally {
        reader.releaseLock();
      }
    } catch (error: any) {
      console.error('[API] sendChatMessageStream failed:', error);

      // Re-throw with user-friendly message
      if (error.name === 'AbortError') {
        throw new Error('Request timed out. The server took too long to respond. Please try again.');
      }
      if (error.message.includes('fetch')) {
        throw new Error('Network error. Please check your connection and try again.');
      }

      throw error;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  /**
   * Staff entry from the dashboard: trade the dashboard JWT for a staff widget
   * session (optionally opening a module, for test mode).
   */
  async createStaffSession(dashboardToken: string, moduleToken?: string, universityId?: string): Promise<WidgetSession> {
    const q = new URLSearchParams();
    if (moduleToken) q.set('module_token', moduleToken);
    else if (universityId && /^\d+$/.test(universityId)) q.set('university_id', universityId);
    const qs = q.toString() ? `?${q.toString()}` : '';
    const response = await robustFetch(`${this.baseUrl}/api/widget/session/staff${qs}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${dashboardToken}` },
      timeout: 15000,
      retries: 1,
    });
    if (!response.ok) throw new Error(`STAFF_SESSION_${response.status}`);
    const session: WidgetSession = await response.json();
    this.setSessionToken(session.session_token);
    return session;
  }

  /** Old ?professor_agent_token= links open the unified widget as that professor. */
  async createSessionFromAgentToken(professorAgentToken: string): Promise<WidgetSession> {
    const url = `${this.baseUrl}/api/widget/session/agent-token?professor_agent_token=${encodeURIComponent(professorAgentToken)}`;
    const response = await robustFetch(url, { method: 'POST', timeout: 15000, retries: 1 });
    if (!response.ok) throw new Error(`AGENT_SESSION_${response.status}`);
    const session: WidgetSession = await response.json();
    this.setSessionToken(session.session_token);
    return session;
  }

  async getProfessorContext(): Promise<ProfessorContext> {
    const response = await robustFetch(`${this.baseUrl}/api/widget/professor/context`, {
      method: 'GET',
      headers: this.sessionHeaders(),
      timeout: 15000,
      retries: 2,
    });
    if (!response.ok) throw new Error(`PROFESSOR_CONTEXT_${response.status}`);
    return response.json();
  }

  async getStaffUsage(): Promise<TestModeUsage> {
    const response = await robustFetch(`${this.baseUrl}/api/widget/staff/usage`, {
      method: 'GET',
      headers: this.sessionHeaders(),
      timeout: 10000,
      retries: 1,
    });
    if (!response.ok) throw new Error(`STAFF_USAGE_${response.status}`);
    return response.json();
  }

  /** Stream an answer from the professor agent (SSE, same events as the student chat). */
  async *streamProfessorChat(params: {
    message: string;
    courseId?: number | null;
    moduleId?: number | null;
    history: Array<{ role: 'user' | 'assistant'; content: string }>;
  }): AsyncGenerator<{ type: 'chunk' | 'done' | 'error' | 'connected'; content?: string; error?: string }, void, unknown> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 180000);
    try {
      const response = await fetch(`${this.baseUrl}/api/widget/professor/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...this.sessionHeaders() },
        body: JSON.stringify({
          message: params.message,
          course_id: params.courseId ?? null,
          module_id: params.moduleId ?? null,
          history: params.history,
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        const text = await response.text().catch(() => '');
        if (response.status === 401) throw new Error('SESSION_EXPIRED');
        throw new Error(`PROFESSOR_CHAT_${response.status} ${text}`);
      }
      if (!response.body) throw new Error('No response body received');
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const parts = buffer.split('\n\n');
          buffer = parts.pop() || '';
          for (const part of parts) {
            for (const line of part.split('\n')) {
              if (!line.startsWith('data: ')) continue;
              try {
                const data = JSON.parse(line.substring(6));
                if (data.event === 'connected') yield { type: 'connected' };
                else if (data.chunk) yield { type: 'chunk', content: data.chunk };
                else if (data.event === 'done') yield { type: 'done' };
                else if (data.event === 'error') yield { type: 'error', error: data.message };
              } catch {
                /* partial line */
              }
            }
          }
        }
      } finally {
        reader.releaseLock();
      }
    } catch (error: any) {
      if (error?.name === 'AbortError') throw new Error('Request timed out. Please try again.');
      throw error;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  /**
   * Send UP Business chat message
   * Uses UP Business API Key authentication instead of module token
   */
  async sendUpBusinessChatMessage(params: {
    upApiKey: string;
    message: string;
    upId?: string;
    conversationId?: string | null;
    teamName?: string;
  }): Promise<any> {
    const url = `${this.baseUrl}/api/upbusiness/chat`;

    try {
      // Build form data
      const formData = new FormData();
      formData.append('message', params.message);

      if (params.upId) {
        formData.append('up_id', params.upId);
      }

      if (params.conversationId) {
        formData.append('conversation_id', params.conversationId);
      }

      if (params.teamName) {
        formData.append('team_name', params.teamName);
      }

      const response = await robustFetch(url, {
        method: 'POST',
        headers: {
          'X-API-Key': params.upApiKey,
          // Note: Don't set Content-Type, browser will set it with boundary for FormData
        },
        body: formData,
        timeout: 60000, // 60 seconds for AI responses
        retries: 3, // 3 retries for chat
      });

      if (!response.ok) {
        const errorText = await response.text().catch(() => 'Unknown error');

        // Provide user-friendly error messages
        if (response.status === 401 || response.status === 403) {
          throw new Error('Invalid or expired UP Business API key. Please contact support.');
        }
        if (response.status === 429) {
          throw new Error('Too many requests. Please wait a moment and try again.');
        }

        throw new Error(`Chat request failed: ${response.status} - ${errorText}`);
      }

      const data = await response.json();

      // UP Business API returns different structure
      // { combined_analysis, conversation_id, files_analyzed, individual_analyses, ... }
      if (!data?.combined_analysis && !data?.response) {
        throw new Error('Invalid response from server');
      }

      // Normalize response to match widget expectations
      return {
        response: data.combined_analysis || data.response || '',
        conversation_id: data.conversation_id,
        files_used: data.individual_analyses || [],
      };
    } catch (error: any) {
      console.error('[API] sendUpBusinessChatMessage failed:', error);

      // Re-throw with user-friendly message
      if (error.message.includes('fetch')) {
        throw new Error('Network error. Please check your connection and try again.');
      }
      if (error.name === 'AbortError') {
        throw new Error('Request timed out. The server may be slow. Please try again.');
      }

      throw error;
    }
  }

  /**
   * Fetch quiz questions for a module.
   * Pass count=0 for a lightweight pre-flight that returns only available_difficulties.
   */
  async getQuizzes(params: {
    moduleToken: string;
    difficulty?: 'easy' | 'medium' | 'hard';
    count?: number;
    moduleId?: number;
  }): Promise<{ quizzes: any[]; total_available: number; count: number; module_name: string; available_difficulties: string[] }> {
    const count = params.count ?? 5;
    let url = `${this.baseUrl}/api/widget/quizzes?module_token=${encodeURIComponent(params.moduleToken)}&count=${count}${this.moduleParam(params.moduleId)}`;
    if (params.difficulty) {
      url += `&difficulty=${params.difficulty}`;
    }

    try {
      const response = await robustFetch(url, {
        method: 'GET',
        headers: this.sessionHeaders(),
        timeout: 15000,
        retries: 2,
      });

      if (!response.ok) {
        const errorText = await response.text().catch(() => 'Unknown error');
        throw new Error(`Failed to fetch quizzes: ${response.status} - ${errorText}`);
      }

      return await response.json();
    } catch (error: any) {
      console.error('[API] getQuizzes failed:', error);
      throw new Error(`Unable to load quizzes: ${error.message}`);
    }
  }

  /**
   * Submit quiz results — persists the attempt (DynamoDB analytics) and awards
   * gamification XP for completing the quiz. Sends the widget session token so
   * the attempt is tied to the logged-in student.
   */
  async submitQuiz(params: {
    moduleToken: string;
    moduleId?: number | null;
    quizId: number;
    answers: Array<{
      questionNumber: number;
      selectedAnswer: string;
      correctAnswer: string;
      isCorrect: boolean;
      conceptsCovered: string;
      difficulty: string;
    }>;
  }): Promise<{ reward?: { xp_gained?: number; leveled_up?: boolean; new_badges?: string[] } }> {
    const url =
      `${this.baseUrl}/api/widget/quiz/submit?module_token=${encodeURIComponent(params.moduleToken)}` +
      `&quiz_id=${params.quizId}${this.moduleParam(params.moduleId ?? undefined)}`;
    const response = await robustFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...this.sessionHeaders() },
      body: JSON.stringify(params.answers),
      timeout: 15000,
      retries: 1,
    });
    if (!response.ok) {
      throw new Error(`Failed to submit quiz: ${response.status}`);
    }
    return await response.json();
  }

  /**
   * Check if the module requires student verification (matricula)
   */
  async requiresVerification(moduleToken: string): Promise<{
    requires_verification: boolean;
    course_name: string;
    tutor_language?: string;
    /** "empty": no students registered yet; "ended": the class was removed when its time ran out. */
    roster_status?: 'ok' | 'empty' | 'ended';
    roster_ended_at?: string | null;
  }> {
    const url = `${this.baseUrl}/api/widget/requires-verification?module_token=${encodeURIComponent(moduleToken)}`;

    try {
      const response = await robustFetch(url, {
        method: 'GET',
        timeout: 15000,
        retries: 2,
      });

      if (!response.ok) {
        const errorText = await response.text().catch(() => 'Unknown error');
        throw new Error(`Failed to check verification: ${response.status} - ${errorText}`);
      }

      return await response.json();
    } catch (error: any) {
      console.error('[API] requiresVerification failed:', error);
      throw new Error(`Unable to check verification requirement: ${error.message}`);
    }
  }

  /**
   * Verify a student's matricula for a given module
   */
  async verifyStudent(moduleToken: string, matricula: string): Promise<{ verified: boolean; student_id?: number; student_name?: string; verification_token?: string; message?: string }> {
    const url = `${this.baseUrl}/api/widget/verify-student?module_token=${encodeURIComponent(moduleToken)}`;

    try {
      const response = await robustFetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ matricula }),
        timeout: 15000,
        retries: 2,
      });

      if (!response.ok) {
        const errorText = await response.text().catch(() => 'Unknown error');

        // Parse the detail from the backend error response
        let detail = '';
        try {
          const parsed = JSON.parse(errorText);
          detail = parsed.detail || '';
        } catch { /* ignore */ }

        // 401 from verify-student means matricula not found — return as unverified
        if (response.status === 401 && detail) {
          return { verified: false, message: detail };
        }

        if (response.status === 403) {
          throw new Error('Invalid or expired access token. Please refresh the page.');
        }

        throw new Error(`Verification failed: ${response.status} - ${errorText}`);
      }

      return await response.json();
    } catch (error: any) {
      console.error('[API] verifyStudent failed:', error);

      if (error.message.includes('fetch')) {
        throw new Error('Network error. Please check your connection and try again.');
      }
      if (error.name === 'AbortError') {
        throw new Error('Request timed out. Please try again.');
      }

      throw error;
    }
  }

  /**
   * Check if a student has given all required LGPD consents
   */
  async checkConsentStatus(moduleToken: string, studentId: number): Promise<{ has_all_consents: boolean; consents: Record<string, any> }> {
    const url = `${this.baseUrl}/api/widget/privacy/consent-status?module_token=${encodeURIComponent(moduleToken)}&student_id=${studentId}`;

    try {
      const response = await robustFetch(url, {
        method: 'GET',
        headers: this.sessionHeaders(),
        timeout: 15000,
        retries: 2,
      });

      if (!response.ok) {
        const errorText = await response.text().catch(() => 'Unknown error');
        throw new Error(`Failed to check consent: ${response.status} - ${errorText}`);
      }

      return await response.json();
    } catch (error: any) {
      console.error('[API] checkConsentStatus failed:', error);
      throw new Error(`Unable to check consent status: ${error.message}`);
    }
  }

  /**
   * Record student consent for LGPD compliance
   */
  async recordConsent(moduleToken: string, studentId: number, consentTypes: string[]): Promise<{ status: string; recorded_consents: string[] }> {
    const url = `${this.baseUrl}/api/widget/privacy/record-consent?module_token=${encodeURIComponent(moduleToken)}`;

    try {
      const response = await robustFetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...this.sessionHeaders(),
        },
        body: JSON.stringify({
          student_id: studentId,
          consent_types: consentTypes,
        }),
        timeout: 15000,
        retries: 2,
      });

      if (!response.ok) {
        const errorText = await response.text().catch(() => 'Unknown error');
        throw new Error(`Failed to record consent: ${response.status} - ${errorText}`);
      }

      return await response.json();
    } catch (error: any) {
      console.error('[API] recordConsent failed:', error);
      throw new Error(`Unable to record consent: ${error.message}`);
    }
  }

  /**
   * Export all personal data for a student (LGPD Art. 18 - Right to Portability).
   * Returns the student profile, chat interactions, consents and course enrollments.
   */
  async exportStudentData(moduleToken: string, studentId: number): Promise<{
    student: Record<string, any>;
    retention_policy?: string;
    interactions: any[];
    consents: any[];
    courses: any[];
  }> {
    const url = `${this.baseUrl}/api/widget/privacy/student/${studentId}/export-data?module_token=${encodeURIComponent(moduleToken)}`;

    try {
      const response = await robustFetch(url, {
        method: 'GET',
        headers: this.sessionHeaders(),
        timeout: 30000,
        // A full export pages through the whole chat history — retrying a
        // server error just repeats that work and triples the wait.
        retries: 0,
      });

      if (!response.ok) {
        const errorText = await response.text().catch(() => 'Unknown error');
        throw new Error(`Failed to export data: ${response.status} - ${errorText}`);
      }

      return await response.json();
    } catch (error: any) {
      console.error('[API] exportStudentData failed:', error);
      throw new Error(`Unable to export your data: ${error.message}`);
    }
  }

  /**
   * Health check - verify API is reachable
   */
  async getAssignments(moduleToken: string, moduleId?: number): Promise<any[]> {
    const url = `${this.baseUrl}/api/widget/assignments?module_token=${encodeURIComponent(moduleToken)}${this.moduleParam(moduleId)}`;
    const response = await robustFetch(url, { method: 'GET', headers: this.sessionHeaders(), timeout: 10000, retries: 1 });
    if (!response.ok) throw new Error(`Failed to fetch assignments: ${response.status}`);
    return response.json();
  }

  async getAssignmentDownloadUrl(moduleToken: string, assignmentId: number, moduleId?: number): Promise<string> {
    const url = `${this.baseUrl}/api/widget/assignments/${assignmentId}/download?module_token=${encodeURIComponent(moduleToken)}${this.moduleParam(moduleId)}`;
    const response = await robustFetch(url, { method: 'GET', headers: this.sessionHeaders(), timeout: 10000, retries: 1 });
    if (!response.ok) throw new Error(`Failed to get download URL: ${response.status}`);
    const data = await response.json();
    return data.download_url;
  }

  /**
   * Submit work for async AI feedback (companion widget). Returns immediately;
   * poll getSubmissionFeedback() for the result.
   */
  async submitAssignmentFeedbackAsync(params: {
    moduleToken: string;
    assignmentId: number;
    file: File;
    conversationId?: string;
    moduleId?: number;
    /** Opt-in answer-style prefs (never a condition) — see lib/learningProfile. */
    learningAdaptations?: string[];
    learningNote?: string;
  }): Promise<{ submission_id: number; conversation_id: string; status: string }> {
    const formData = new FormData();
    formData.append('assignment_id', String(params.assignmentId));
    formData.append('file', params.file);
    formData.append('background', 'true');
    if (params.conversationId) formData.append('conversation_id', params.conversationId);
    if (params.moduleId) formData.append('module_id', String(params.moduleId));
    appendLearningFields(formData, params);

    const url = `${this.baseUrl}/api/widget/assignments/get-feedback?module_token=${encodeURIComponent(params.moduleToken)}`;
    const response = await robustFetch(url, {
      method: 'POST',
      headers: this.sessionHeaders(),
      body: formData,
      timeout: 60000,
      retries: 0,
    });
    if (!response.ok) {
      const err = await response.json().catch(() => ({ detail: 'Failed to submit work' }));
      throw new Error(detailText(err.detail) || 'Failed to submit work');
    }
    return response.json();
  }

  /** Poll the status/result of an async feedback submission. */
  async getSubmissionFeedback(moduleToken: string, submissionId: number): Promise<{
    submission_id: number;
    status: 'processing' | 'completed' | 'failed' | string;
    feedback: string | null;
  }> {
    const url = `${this.baseUrl}/api/widget/assignments/submissions/${submissionId}?module_token=${encodeURIComponent(moduleToken)}`;
    const response = await robustFetch(url, {
      method: 'GET',
      headers: this.sessionHeaders(),
      timeout: 15000,
      retries: 1,
    });
    if (!response.ok) throw new Error(`Failed to poll feedback: ${response.status}`);
    return response.json();
  }

  async submitAssignmentFeedback(params: {
    moduleToken: string;
    assignmentId: number;
    file: File;
    studentId?: string;
    conversationId?: string;
    moduleId?: number;
    verificationToken?: string;
    /** Opt-in answer-style prefs (never a condition) — see lib/learningProfile. */
    learningAdaptations?: string[];
    learningNote?: string;
  }): Promise<{ response: string; conversation_id: string; message_id?: string }> {
    const formData = new FormData();
    formData.append('assignment_id', String(params.assignmentId));
    formData.append('file', params.file);
    if (params.studentId) formData.append('student_id', params.studentId);
    if (params.conversationId) formData.append('conversation_id', params.conversationId);
    if (params.moduleId) formData.append('module_id', String(params.moduleId));
    if (params.verificationToken) formData.append('verification_token', params.verificationToken);
    appendLearningFields(formData, params);

    const url = `${this.baseUrl}/api/widget/assignments/get-feedback?module_token=${encodeURIComponent(params.moduleToken)}`;
    const response = await robustFetch(url, {
      method: 'POST',
      headers: this.sessionHeaders(),
      body: formData,
      timeout: 120000,
      retries: 0,
    });
    if (!response.ok) {
      const err = await response.json().catch(() => ({ detail: 'Failed to get feedback' }));
      throw new Error(detailText(err.detail) || 'Failed to get feedback');
    }
    return response.json();
  }

  // ─── Provas (graded exams) ───────────────────────────────────────────────

  /**
   * Exam calls: session JWT + optional X-Exam-Token, errors keep status and
   * `detail.code`. Plain fetch (no automatic retries — the exam view decides
   * what to retry) so `keepalive` works for the pagehide flush.
   */
  private async examJson<T>(
    path: string,
    moduleToken: string,
    moduleId: number | undefined,
    init: { method?: string; body?: unknown; examToken?: string | null; keepalive?: boolean; timeout?: number } = {},
  ): Promise<T> {
    const sep = path.includes('?') ? '&' : '?';
    const url = `${this.baseUrl}${path}${sep}module_token=${encodeURIComponent(moduleToken)}${this.moduleParam(moduleId)}`;
    const headers: Record<string, string> = { ...this.sessionHeaders() };
    if (init.body !== undefined) headers['Content-Type'] = 'application/json';
    if (init.examToken) headers['X-Exam-Token'] = init.examToken;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), init.timeout ?? 20000);
    let response: Response;
    try {
      response = await fetch(url, {
        method: init.method || 'GET',
        headers,
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
        keepalive: init.keepalive,
        signal: controller.signal,
      });
    } catch (err: any) {
      throw new ExamApiError(0, 'network', {}, err?.message || 'network');
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      let parsed: any = null;
      try {
        parsed = await response.json();
      } catch {
        /* non-JSON error body */
      }
      // FastAPI: {"detail": {...}} or {"detail": "text"}; tolerate a bare {code}.
      const raw = parsed && typeof parsed === 'object' ? (parsed.detail ?? parsed) : null;
      const detail: Record<string, any> =
        raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : { message: typeof raw === 'string' ? raw : '' };
      let code: string | null = typeof detail.code === 'string' ? detail.code : null;
      if (!code && response.status === 401) code = 'SESSION_EXPIRED';
      throw new ExamApiError(response.status, code, detail, typeof detail.message === 'string' ? detail.message : undefined);
    }
    if (response.status === 204) return undefined as T;
    return response.json();
  }

  async listExams(moduleToken: string, moduleId?: number): Promise<ExamListResponse> {
    return this.examJson('/api/widget/exams', moduleToken, moduleId);
  }

  async verifyExamPin(
    moduleToken: string,
    moduleId: number | undefined,
    examId: number,
    pin: string,
  ): Promise<{ exam_token: string; expires_in: number }> {
    return this.examJson(`/api/widget/exams/${examId}/pin`, moduleToken, moduleId, { method: 'POST', body: { pin } });
  }

  async startExam(
    moduleToken: string,
    moduleId: number | undefined,
    examId: number,
    examToken: string | null,
  ): Promise<ExamAttemptPayload> {
    const clientInfo = typeof navigator !== 'undefined' ? navigator.userAgent.slice(0, 500) : undefined;
    return this.examJson(`/api/widget/exams/${examId}/start`, moduleToken, moduleId, {
      method: 'POST',
      body: { acknowledged: true, client_info: clientInfo },
      examToken,
    });
  }

  async saveExamAnswer(
    moduleToken: string,
    moduleId: number | undefined,
    examToken: string,
    attemptId: number,
    questionId: number,
    body: { session_nonce: string; selected_option_index?: number | null; text?: string | null },
  ): Promise<{ saved_at: string; remaining_seconds: number | null }> {
    return this.examJson(`/api/widget/exams/attempts/${attemptId}/answers/${questionId}`, moduleToken, moduleId, {
      method: 'PUT',
      body,
      examToken,
    });
  }

  async sendExamEvents(
    moduleToken: string,
    moduleId: number | undefined,
    examToken: string,
    attemptId: number,
    body: { session_nonce: string; events: ExamIntegrityEvent[] },
    keepalive = false,
  ): Promise<{ remaining_seconds: number | null; status: string }> {
    return this.examJson(`/api/widget/exams/attempts/${attemptId}/events`, moduleToken, moduleId, {
      method: 'POST',
      body,
      examToken,
      keepalive,
    });
  }

  async submitExam(
    moduleToken: string,
    moduleId: number | undefined,
    examToken: string,
    attemptId: number,
    sessionNonce: string,
  ): Promise<{ status: string; submitted_at: string }> {
    return this.examJson(`/api/widget/exams/attempts/${attemptId}/submit`, moduleToken, moduleId, {
      method: 'POST',
      body: { session_nonce: sessionNonce },
      examToken,
      keepalive: true,
    });
  }

  /** Released grade + feedback of one of the student's own attempts (no PIN). 403 staff_preview for staff. */
  async getExamAttemptResult(moduleToken: string, moduleId: number | undefined, attemptId: number): Promise<ExamAttemptResult> {
    return this.examJson(`/api/widget/exams/attempts/${attemptId}/result`, moduleToken, moduleId);
  }

  /**
   * The student's contestations of one attempt with the professor's replies (works while the
   * correction is reopened). 403 staff_preview for staff, 404 when the attempt has none or isn't theirs.
   */
  async getExamAttemptAppeals(
    moduleToken: string,
    moduleId: number | undefined,
    attemptId: number,
  ): Promise<ExamAttemptAppeals> {
    return this.examJson(`/api/widget/exams/attempts/${attemptId}/appeals`, moduleToken, moduleId);
  }

  /**
   * Contest a released correction (general, or one question by position). Errors: 409 too_many_appeals
   * (max open per attempt), 403 staff_preview, 404 when not the student's own released attempt.
   */
  async createExamAppeal(
    moduleToken: string,
    moduleId: number | undefined,
    attemptId: number,
    body: { message: string; question_position?: number },
  ): Promise<ExamGradeAppeal> {
    return this.examJson(`/api/widget/exams/attempts/${attemptId}/appeals`, moduleToken, moduleId, {
      method: 'POST',
      body,
    });
  }

  async healthCheck(): Promise<boolean> {
    try {
      const response = await robustFetch(`${this.baseUrl}/health`, {
        method: 'GET',
        timeout: 5000,
        retries: 1,
      });
      return response.ok;
    } catch {
      return false;
    }
  }
}

// Export singleton instance
export const apiClient = new WidgetAPIClient();
