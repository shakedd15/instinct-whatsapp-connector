import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ConnectionInfo, ContactPolicy, Conversation, Draft, Message, OutboxItem, PageView, SyncState, ViewCommon } from '../shared/types.js';

const icons = {
  mark: <><path d="M5 5h14v10H9l-4 4V5Z"/><path d="M9 9h6M9 12h4"/></>,
  inbox: <><path d="M4 4h16l2 10v5H2v-5L4 4Z"/><path d="M2 14h6l2 2h4l2-2h6"/></>,
  chats: <><path d="M4 4h16v13H9l-5 4V4Z"/><path d="M8 9h8M8 12h6"/></>,
  check: <path d="m5 12 4 4L19 6"/>,
  send: <><path d="m3 4 18 8-18 8 4-8-4-8Z"/><path d="M7 12h14"/></>,
  sync: <><path d="M20 8a8 8 0 0 0-14-2L3 9m0-5v5h5m-4 7a8 8 0 0 0 14 2l3-3m0 5v-5h-5"/></>,
  settings: <><path d="M4 7h16M4 17h16"/><circle cx="8" cy="7" r="2.5"/><circle cx="16" cy="17" r="2.5"/></>,
  logout: <><path d="M10 4H5v16h5m3-12 4 4-4 4m-5-4h12"/></>,
  search: <><circle cx="10" cy="10" r="5.5"/><path d="m14 14 5 5"/></>,
  next: <path d="m15 6-6 6 6 6"/>,
  back: <path d="m9 6 6 6-6 6"/>,
  up: <path d="m6 15 6-6 6 6"/>,
  download: <><path d="M12 3v12m-4-4 4 4 4-4M4 16v4h16v-4"/></>,
  upload: <><path d="M12 15V3m-4 4 4-4 4 4M4 16v4h16v-4"/></>,
  lock: <><rect x="5" y="10" width="14" height="10" rx="2"/><path d="M8 10V7a4 4 0 1 1 8 0v3m-4 4v2"/></>,
  clock: <><circle cx="12" cy="12" r="8"/><path d="M12 7v5l3 2"/></>,
  alert: <><path d="M12 3 2 20h20L12 3Zm0 6v4m0 3v1"/></>,
  image: <><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="9" r="1.5"/><path d="m4 17 5-4 4 3 4-5 4 4"/></>,
  edit: <><path d="m5 15 11-11 4 4L9 19H5v-4Zm9-9 4 4"/></>,
} satisfies Record<string, ReactNode>;

type IconName = keyof typeof icons;
type Tone = 'neutral' | 'good' | 'waiting' | 'danger' | 'caution';
type ButtonVariant = 'primary' | 'secondary' | 'quiet' | 'danger';
type ListView = Extract<PageView, { page: 'inbox' | 'chats' }>;
type ChatView = Extract<PageView, { page: 'chat' }>;
type SettingsView = Extract<PageView, { page: 'settings' }>;

const connectionLabels: Record<ConnectionInfo['state'], [string, Tone]> = {
  offline: ['מנותק', 'neutral'], connecting: ['מתחבר', 'caution'], pairing: ['ממתין לסריקה', 'caution'],
  connected: ['מחובר', 'good'], unavailable: ['לא זמין', 'danger'],
};
const sendLabels: Record<OutboxItem['status'], [string, Tone]> = {
  queued: ['ממתינה לשליחה', 'waiting'], preparing: ['בהכנה לשליחה', 'caution'], sending: ['בשליחה', 'caution'],
  accepted: ['התקבלה ב־WhatsApp', 'good'],
  delivered: ['נמסרה', 'good'], failed: ['השליחה נכשלה', 'danger'], cancelled: ['השליחה בוטלה', 'neutral'],
  unknown: ['סטטוס לא ודאי', 'caution'],
};
const draftLabels: Record<Draft['status'], [string, Tone]> = {
  draft: ['ממתינה לאישור', 'waiting'], approved: ['מאושרת', 'good'], queued: ['ממתינה לשליחה', 'caution'],
  sent: ['נשלחה', 'good'], stale: ['פג תוקף הטיוטה', 'neutral'],
};
const syncLabels: Record<SyncState, [string, Tone]> = {
  starting: ['מתחיל', 'caution'], connecting: ['מתחבר', 'caution'], 'catching-up': ['מעדכן הודעות', 'caution'],
  ready: ['הסתיים', 'good'], failed: ['הסנכרון נכשל', 'danger'],
};
const navigation: { path: string; label: string; icon: IconName; owner?: true }[] = [
  { path: '/inbox', label: 'תיבת נכנס', icon: 'inbox' },
  { path: '/chats', label: 'כל השיחות', icon: 'chats' },
  { path: '/approvals', label: 'אישורים', icon: 'check', owner: true },
  { path: '/outbox', label: 'תיבת יוצא', icon: 'send' },
  { path: '/sync', label: 'סנכרון', icon: 'sync' },
  { path: '/settings', label: 'הגדרות', icon: 'settings', owner: true },
];
const pageTitles: Record<PageView['page'], string> = {
  login: 'כניסה', inbox: 'תיבת נכנס', chats: 'כל השיחות', chat: 'שיחה', approvals: 'אישורים',
  outbox: 'תיבת יוצא', sync: 'סנכרון', settings: 'הגדרות', import: 'ייבוא שיחה', error: 'דף שגיאה',
};
const dateFormatter = new Intl.DateTimeFormat('he-IL', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Jerusalem' });
const timeFormatter = new Intl.DateTimeFormat('he-IL', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Jerusalem' });
const dayFormatter = new Intl.DateTimeFormat('he-IL', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Jerusalem' });
const numberFormatter = new Intl.NumberFormat('he-IL');

function localPath(base: string, id: string, action = ''): string {
  return `${base}/${encodeURIComponent(id)}${action ? `/${action}` : ''}`;
}

function Icon({ name }: { name: IconName }) {
  return <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{icons[name]}</svg>;
}

function Badge({ value }: { value: [string, Tone] }) {
  return <span className={`badge badge--${value[1]}`}><span aria-hidden="true" />{value[0]}</span>;
}

function Stamp({ at, mode = 'full' }: { at?: number; mode?: 'full' | 'time' | 'date' }) {
  if (at === undefined || at <= 0 || !Number.isFinite(new Date(at).valueOf())) return <span className="muted">טרם</span>;
  const date = new Date(at);
  const formatted = mode === 'full' ? `${dateFormatter.format(date)}, ${timeFormatter.format(date)}` : (mode === 'time' ? timeFormatter : dateFormatter).format(date);
  return <time dir="ltr" dateTime={date.toISOString()}>{formatted}</time>;
}

function Avatar({ title, size = 'default' }: { title: string; size?: 'default' | 'large' | 'small' }) {
  const clean = title.trim();
  const first = Array.from(clean)[0];
  const hue = (first?.codePointAt(0) ?? 0) % 5;
  const initials = clean.split(/\s+/u, 2).map(part => Array.from(part)[0]).join('').toLocaleUpperCase('he');
  return <span className={`avatar avatar--${size} tint-${hue}`} aria-hidden="true" dir="auto">{initials || '•'}</span>;
}

function Button({ children, icon, variant = 'secondary' }: { children: ReactNode; icon?: IconName; variant?: ButtonVariant }) {
  return <button className={`button button--${variant}`} type="submit">{icon && <Icon name={icon} />}{children}</button>;
}

function PostForm({ view, action, className, children }: { view: ViewCommon; action: string; className?: string; children: ReactNode }) {
  return <form action={action} method="post" className={className}>
    <input type="hidden" name="_csrf" value={view.csrfToken} />
    <input type="hidden" name="requestId" value={view.requestId} />
    {children}
  </form>;
}

function Action({ view, action, children, icon, variant }: { view: ViewCommon; action: string; children: ReactNode; icon?: IconName; variant?: ButtonVariant }) {
  return <PostForm view={view} action={action}><Button icon={icon} variant={variant}>{children}</Button></PostForm>;
}

function DraftVersionFields({ draft }: { draft: Draft }) {
  return <><input type="hidden" name="revision" value={draft.revision} />
    <input type="hidden" name="contextVersion" value={draft.contextVersion} /></>;
}

function ApproveDraftAction({ view, draft, variant }: { view: ViewCommon; draft: Draft; variant?: ButtonVariant }) {
  return <PostForm view={view} action={localPath('/drafts', draft.id, 'approve')}>
    <DraftVersionFields draft={draft} />
    <Button variant={variant} icon="check">{draft.status === 'approved' ? 'חידוש אישור' : 'אישור טיוטה שמורה'}</Button>
  </PostForm>;
}

function LinkButton({ href, children, icon, variant = 'secondary' }: { href: string; children: ReactNode; icon?: IconName; variant?: ButtonVariant }) {
  return <a className={`button button--${variant}`} href={href}>{icon && <Icon name={icon} />}{children}</a>;
}

function MoreLink({ path, cursor, filters = '' }: { path: string; cursor?: string; filters?: string }) {
  if (!cursor) return null;
  const href = `${path}?before=${encodeURIComponent(cursor)}${filters ? `&${filters}` : ''}`;
  return <div className="older-row"><LinkButton href={href} icon="next" variant="quiet">טען עוד</LinkButton></div>;
}

function Flash({ view }: { view: ViewCommon }) {
  return <>{view.error && <p className="flash flash--error" role="alert"><Icon name="alert" /><span dir="auto">{view.error}</span></p>}
    {view.notice && <p className="flash flash--success" role="status"><Icon name="check" /><span dir="auto">{view.notice}</span></p>}</>;
}

function Brand({demo=false}:{demo?:boolean}) {
  return <div className="brand"><span className="brand-icon"><Icon name="mark" /></span>
    <span className="brand-name"><strong dir="ltr">Instinct</strong><span>{demo?'הדגמה · הודעות לדוגמה':'תיבת WhatsApp אישית'}</span></span>
  </div>;
}

function Sidebar({ view }: { view: PageView }) {
  const activePath = view.page === 'chat' || view.page === 'import' ? '/chats' : `/${view.page}`;
  const canManage = view.viewer?.role === 'owner';
  return <aside className="sidebar" aria-label="סרגל צד">
    <a href="/inbox" className="brand-link" aria-label="Instinct, תיבת נכנס"><Brand demo={view.demo} /></a>
    <nav className="navigation" aria-label="ניווט ראשי">
      {navigation.filter(link => canManage || !link.owner).map(link => <a key={link.path} href={link.path} aria-current={link.path === activePath ? 'page' : undefined}>
        <Icon name={link.icon} /><span>{link.label}</span>
      </a>)}
    </nav>
    <div className="sidebar-bottom">
      <div className="sidebar-status"><span className={`connection-dot connection-dot--${connectionLabels[view.connection.state][1]}`} aria-hidden="true" />
        <span>WhatsApp {connectionLabels[view.connection.state][0]}</span>{view.demo && <small>הדגמה</small>}
      </div>
      {view.viewer && <div className="account">
        <Avatar title={view.viewer.username} size="small" />
        <div className="account-name"><strong dir="auto">{view.viewer.username}</strong><span>{canManage ? 'ניהול' : 'עוזר'}</span></div>
        <PostForm view={view} action="/logout"><button type="submit" className="icon-button" aria-label="יציאה מהחשבון" title="יציאה מהחשבון"><Icon name="logout" /></button></PostForm>
      </div>}
    </div>
  </aside>;
}

function Empty({ title, text, icon = 'inbox', children }: { title: string; text?: string; icon?: IconName; children?: ReactNode }) {
  return <div className="empty"><span className="empty-icon"><Icon name={icon} /></span><h2>{title}</h2>
    {text && <p>{text}</p>}{children}</div>;
}

function Login({ view }: { view: Extract<PageView, { page: 'login' }> }) {
  return <main id="main" className="login-layout">
    <div className="login-intro"><Brand demo={view.demo} /><div className="login-copy"><h1>כל השיחות,<br />מקום אחד למענה.</h1>
      <p>תיבת העבודה האישית שלך להודעות WhatsApp.</p></div>
      <span className="login-private"><Icon name="lock" /> כניסה לחשבון פרטי</span>
    </div>
    <section className="login-content" aria-labelledby="login-title">
      <div className="login-panel">
        <h2 id="login-title">כניסה לחשבון</h2>
        {view.demo && <p className="demo-note">סביבת הדגמה · הודעות לדוגמה</p>}
        <Flash view={view} />
        <PostForm view={view} action="/login" className="fields">
          <label className="field" htmlFor="username">שם משתמש<input id="username" name="username" autoComplete="username" dir="auto" required /></label>
          <label className="field" htmlFor="password">סיסמה<input id="password" name="password" type="password" autoComplete="current-password" dir="ltr" required /></label>
          <label className="field" htmlFor="code">קוד אימות <span className="field-hint">יש למלא אם מוגדר אימות דו־שלבי</span>
            <input id="code" name="code" inputMode="numeric" autoComplete="one-time-code" dir="ltr" pattern="[0-9]{6}" maxLength={6} />
          </label>
          <Button variant="primary" icon="next">כניסה</Button>
        </PostForm>
      </div>
    </section>
  </main>;
}

function ConversationRow({ conversation }: { conversation: Conversation }) {
  return <li>
    <a className="conversation-row" href={localPath('/chats', conversation.id)}>
      <Avatar title={conversation.title} />
      <div className="conversation-row-body">
        <div className="conversation-row-top"><strong dir="auto">{conversation.title}</strong><Stamp at={conversation.lastMessageAt} /></div>
        <p dir="auto">{conversation.preview || 'אין הודעות להצגה'}</p>
        {conversation.pending && <Badge value={['ממתינה למענה', 'waiting']} />}
      </div>
    </a>
  </li>;
}

function ConversationList({ view }: { view: ListView }) {
  const inbox = view.page === 'inbox';
  const queryStart = view.path.indexOf('?');
  const pendingFilter = queryStart !== -1 && new URLSearchParams(view.path.slice(queryStart + 1)).get('pending') === '1';
  const pending = inbox || pendingFilter;
  const searchParam = view.query ? `q=${encodeURIComponent(view.query)}` : '';
  const filters = [searchParam, pendingFilter ? 'pending=1' : ''].filter(Boolean).join('&');
  return <section className="conversation-list" aria-labelledby="list-title">
    <div className="conversation-list-head">
      <div className="title-line"><h1 id="list-title">{pageTitles[view.page]}</h1><span className="count" aria-label={`${view.conversations.length} שיחות`}>{numberFormatter.format(view.conversations.length)}</span></div>
      <form action="/chats" method="get" className="search-form" role="search">
        {pending && <input type="hidden" name="pending" value="1" />}
        <label className="visually-hidden" htmlFor="chat-search">חיפוש שיחות</label>
        <input id="chat-search" name="q" defaultValue={view.query} placeholder="חיפוש לפי שם או הודעה" dir="auto" />
        <button className="icon-button" type="submit" aria-label="חיפוש"><Icon name="search" /></button>
      </form>
      <nav className="filters" aria-label="סינון שיחות">
        <a href={searchParam ? `/chats?${searchParam}` : '/chats'} aria-current={!pending ? 'page' : undefined}>כל השיחות</a>
        <a href={`/chats?pending=1${searchParam ? `&${searchParam}` : ''}`} aria-current={pending ? 'page' : undefined}>ממתינות למענה</a>
      </nav>
    </div>
    {view.conversations.length ? <ul className="conversation-rows">{view.conversations.map(conversation => <ConversationRow key={conversation.id} conversation={conversation} />)}</ul> :
      <p className="list-empty">{view.query ? 'לא נמצאו שיחות שמתאימות לחיפוש.' : pending ? 'אין שיחות שמחכות למענה.' : 'אין שיחות להצגה.'}</p>}
    <MoreLink path={`/${view.page}`} cursor={view.nextCursor} filters={filters} />
  </section>;
}

function ListPage({ view }: { view: ListView }) {
  const focus = view.conversations.find(conversation => conversation.pending) ?? view.conversations[0];
  return <div className="workspace workspace--list">
    <ConversationList view={view} />
    <section className="workspace-main list-main" aria-labelledby="list-context-title">
      <Flash view={view} />
      <div className="list-context">
        {focus ? <>
          <span className="context-symbol"><Icon name={focus.pending ? 'inbox' : 'chats'} /></span>
          <h2 id="list-context-title">{focus.pending ? 'שיחה שמחכה למענה' : 'שיחה אחרונה'}</h2>
          <div className="focus-card">
            <div className="focus-card-top"><Avatar title={focus.title} size="large" /><div><h3 dir="auto">{focus.title}</h3><Stamp at={focus.lastMessageAt} /></div>
              {focus.pending && <Badge value={['ממתינה למענה', 'waiting']} />}
            </div>
            <p className="focus-preview" dir="auto">{focus.preview || 'אין הודעות להצגה'}</p>
            <LinkButton href={localPath('/chats', focus.id)} variant="primary" icon="next">פתיחת השיחה</LinkButton>
          </div>
        </> : <div id="list-context-title">
          <Empty title={view.query ? 'לא נמצאו שיחות' : view.page === 'inbox' ? 'התיבה פנויה' : 'אין שיחות להצגה'} text={view.query ? 'אפשר לשנות את החיפוש או להציג את כל השיחות.' : undefined}>
            <LinkButton href={view.query || view.page === 'inbox' ? '/chats' : '/sync'} icon={view.query || view.page === 'inbox' ? 'chats' : 'sync'}>{view.query || view.page === 'inbox' ? 'כל השיחות' : 'מעבר לסנכרון'}</LinkButton>
          </Empty>
        </div>}
      </div>
    </section>
  </div>;
}

function MessageBubble({ message }: { message: Message }) {
  if (message.type === 'notice') return <li className="message-notice"><span dir="auto">{message.text}</span><Stamp at={message.at} mode="time" /></li>;
  const delivery = message.delivery === 'read' ? 'נקראה' : message.delivery === 'delivered' ? 'נמסרה' : message.delivery === 'accepted' ? 'התקבלה ב־WhatsApp' : undefined;
  return <li className={`message message--${message.fromMe ? 'outgoing' : 'incoming'}`}>
    <div className="message-bubble">
      <div className="message-meta"><strong dir="auto">{message.senderName || (message.fromMe ? 'אני' : 'איש קשר')}</strong><span>{message.fromMe ? 'יוצאת' : 'נכנסת'}</span></div>
      {message.type === 'image' && (message.mediaId ? <img className="message-image" src={localPath('/media', message.mediaId)} alt={message.text || 'תמונה מהשיחה'} loading="lazy" decoding="async" /> :
        <span className="missing-media"><Icon name="image" /> התמונה לא זמינה</span>)}
      {message.text && <p dir="auto">{message.text}</p>}
      <div className="message-time"><Stamp at={message.at} mode="time" />{message.source === 'import' && <span>יובאה</span>}{delivery && <span>{delivery}</span>}</div>
    </div>
  </li>;
}

function MessageThread({ view }: { view: ChatView }) {
  const { messages, olderCursor, conversation } = view;
  return <section className="thread" aria-label="הודעות בשיחה">
    {olderCursor !== undefined && <div className="older-row"><LinkButton href={`${localPath('/chats', conversation.id)}?before=${encodeURIComponent(olderCursor)}`} icon="up" variant="quiet">הודעות קודמות</LinkButton></div>}
    {messages.length ? <ol className="messages">
      {messages.map((message, index) => {
        const day = dayFormatter.format(message.at);
        const previous = messages[index - 1];
        return <MessageGroup key={message.id} message={message} day={day} showDay={!previous || dayFormatter.format(previous.at) !== day} />;
      })}
    </ol> : <Empty title="אין הודעות להצגה" icon="chats" />}
  </section>;
}

function MessageGroup({ message, day, showDay }: { message: Message; day: string; showDay: boolean }) {
  return <>{showDay && <li className="day-break"><span>{day}</span></li>}<MessageBubble message={message} /></>;
}

function ChatDetails({ view }: { view: ChatView }) {
  const { conversation } = view;
  const chatPath = localPath('/chats', conversation.id);
  return <aside className="chat-details" aria-label="פרטי השיחה">
    <LinkButton href="/chats" variant="quiet" icon="back">כל השיחות</LinkButton>
    <div className="contact-details"><Avatar title={conversation.title} size="large" />
      <h2 dir="auto">{conversation.title}</h2><p>{conversation.isGroup ? 'שיחה קבוצתית' : 'שיחה אישית'}</p>
      <Badge value={conversation.pending ? ['ממתינה למענה', 'waiting'] : ['טופלה', 'good']} />
    </div>
    <dl className="detail-list">
      <div><dt>הודעה אחרונה</dt><dd><Stamp at={conversation.lastMessageAt} /></dd></div>
      <div><dt>היסטוריה זמינה</dt><dd>{conversation.historyComplete ? 'מלאה' : 'חלקית'}{conversation.historyStart !== undefined && <span className="history-start">מ־<Stamp at={conversation.historyStart} mode="date" /></span>}</dd></div>
    </dl>
    <div className="chat-tools">
      <LinkButton href={`${chatPath}/export`} icon="download" variant="quiet">ייצוא שיחה</LinkButton>
      {view.viewer?.role === 'owner' && <LinkButton href={`${chatPath}/import`} icon="upload" variant="quiet">ייבוא שיחה</LinkButton>}
      {conversation.pending && <PostForm view={view} action={`${chatPath}/resolve`}>
        <input type="hidden" name="contextVersion" value={conversation.contextVersion} />
        <Button icon="check" variant="quiet">סימון כטופלה</Button>
      </PostForm>}
    </div>
  </aside>;
}

function DraftEditor({ view }: { view: ChatView }) {
  const { draft, conversation, policy } = view;
  const editable = draft?.status === 'draft' || draft?.status === 'approved';
  const autoActive = view.viewer?.role === 'agent' && policy.readAllowed && policy.autoReply && (policy.autoUntil ?? 0) > Date.now();
  const canSend = editable && !conversation.isGroup && (draft.status === 'approved' || autoActive);
  const text = editable ? draft.text : '';
  return <section className="composer" aria-labelledby="composer-title">
    <header className="composer-head"><div className="composer-heading"><Icon name="edit" /><h2 id="composer-title">טיוטת תשובה</h2></div>
      {draft && <Badge value={draftLabels[draft.status]} />}
    </header>
    {draft && !editable && <details className="previous-draft">
      <summary>טיוטה קודמת</summary><textarea aria-label="טיוטה קודמת" readOnly value={draft.text} dir="auto" rows={3} />
    </details>}
    {draft?.status === 'stale' && <p className="form-hint">השיחה השתנתה מאז שמירת הטיוטה. אפשר לנסח מענה חדש.</p>}
    <PostForm view={view} action={localPath('/chats', conversation.id, 'drafts')}>
      <input type="hidden" name="contextVersion" value={conversation.contextVersion} />
      {editable && <><input type="hidden" name="draftId" value={draft.id} /><input type="hidden" name="revision" value={draft.revision} /></>}
      <label className="visually-hidden" htmlFor="draft-text">{editable ? 'תוכן הטיוטה' : 'טיוטה חדשה'}</label>
      <textarea id="draft-text" name="text" defaultValue={text} rows={3} required dir="auto" placeholder="כתיבת תשובה לשיחה…" />
      <div className="composer-save"><span id="draft-counter" className="draft-counter" aria-hidden="true" /><Button variant="primary">שמירת טיוטה</Button></div>
    </PostForm>
    {conversation.isGroup ? <p className="form-hint">בקשות שליחה זמינות בשיחות אישיות.</p> : editable && <div className="composer-actions">
      {view.viewer?.role === 'owner' && <ApproveDraftAction view={view} draft={draft} />}
      {!canSend && <p className="form-hint">הטיוטה זמינה לשליחה אחרי אישור החשבון המנהל.</p>}
      {canSend && <details className="send-review"><summary>בקשת שליחה</summary>
        <p className="form-hint">תוכן הטיוטה השמורה שתישלח</p>
        <p className="record-text" dir="auto">{draft.text}</p>
        <PostForm view={view} action={localPath('/drafts', draft.id, 'send')}>
          <DraftVersionFields draft={draft} />
          <Button icon="send">בקשת שליחת הטיוטה השמורה</Button>
        </PostForm>
      </details>}
    </div>}
  </section>;
}

function OutboxStatus({ item }: { item: OutboxItem }) {
  return <div className="outbox-status"><Badge value={sendLabels[item.status]} />
    {item.status === 'unknown' && <p>לא התקבל אישור שליחה. כדאי לבדוק את השיחה ב־WhatsApp לפני ניסיון נוסף.</p>}
    {item.status === 'failed' && <p>הבקשה הסתיימה ללא אישור שליחה.</p>}
    {item.errorCode && <code dir="ltr">{item.errorCode}</code>}
  </div>;
}

function Chat({ view }: { view: ChatView }) {
  return <div className="workspace workspace--chat">
    <section className="workspace-main chat-main" aria-labelledby="chat-title">
      <header className="chat-header"><div className="chat-heading"><Avatar title={view.conversation.title} /><div><h1 id="chat-title" dir="auto">{view.conversation.title}</h1>
        <p>{view.conversation.isGroup ? 'שיחה קבוצתית' : 'שיחה אישית'} ב־WhatsApp</p></div></div>
        {view.conversation.pending && <Badge value={['ממתינה למענה', 'waiting']} />}
      </header>
      <Flash view={view} />
      <MessageThread view={view} />
      {view.outbox.length > 0 && <details className="chat-outbox"><summary>מעקב שליחה בשיחה</summary><ul className="compact-list">
        {view.outbox.map(item => <li key={item.id}><OutboxStatus item={item} /><Stamp at={item.updatedAt} /></li>)}
      </ul></details>}
      <DraftEditor view={view} />
    </section>
    <ChatDetails view={view} />
  </div>;
}

function PageHeading({ title, description, children }: { title: string; description?: string; children?: ReactNode }) {
  return <header className="page-heading"><div><h1>{title}</h1>{description && <p>{description}</p>}</div>{children && <div className="actions">{children}</div>}</header>;
}

function Approvals({ view }: { view: Extract<PageView, { page: 'approvals' }> }) {
  return <div className="wide-page"><PageHeading title={pageTitles.approvals} description="בדיקת טיוטות לפני שליחתן ב־WhatsApp." />
    <Flash view={view} />
    {view.items.length ? <ul className="records">{view.items.map(({ draft, conversation }) => <li className="record" key={draft.id}>
      <div className="record-contact"><Avatar title={conversation.title} /><div><a href={localPath('/chats', conversation.id)} dir="auto">{conversation.title}</a><Stamp at={draft.updatedAt} /></div></div>
      <p className="record-text" dir="auto">{draft.text}</p>
      <div className="actions"><Badge value={draftLabels[draft.status]} />{draft.status === 'draft' && !conversation.isGroup && <ApproveDraftAction view={view} draft={draft} variant="primary" />}</div>
    </li>)}</ul> : <Empty title="אין טיוטות שמחכות לאישור" icon="check"><LinkButton href="/inbox">לתיבת נכנס</LinkButton></Empty>}
  </div>;
}

function Outbox({ view }: { view: Extract<PageView, { page: 'outbox' }> }) {
  return <div className="wide-page"><PageHeading title={pageTitles.outbox} description="מעקב אחר בקשות שליחה ומצב המסירה שלהן." />
    <Flash view={view} />
    {view.items.length ? <ul className="records">{view.items.map(({ item, conversation }) => <li className="record" key={item.id}>
      <div className="record-contact"><Avatar title={conversation?.title ?? item.recipient} /><div>
        {conversation ? <a href={localPath('/chats', conversation.id)} dir="auto">{conversation.title}</a> : <strong dir="auto">{item.recipient}</strong>}
        <Stamp at={item.updatedAt} />
      </div></div>
      <p className="record-text" dir="auto">{item.text}</p>
      <OutboxStatus item={item} />
      {item.status === 'queued' && (view.viewer?.role === 'owner' || item.requestedBy === view.viewer?.id) && <Action view={view} action={localPath('/outbox', item.id, 'dispatch')} icon="send">המשך שליחה</Action>}
    </li>)}</ul> : <Empty title="אין בקשות שליחה להצגה" icon="send"><LinkButton href="/inbox">לתיבת נכנס</LinkButton></Empty>}
    <MoreLink path="/outbox" cursor={view.nextCursor} />
  </div>;
}

function Sync({ view }: { view: Extract<PageView, { page: 'sync' }> }) {
  const running = view.runs.some(run => run.state === 'starting' || run.state === 'connecting' || run.state === 'catching-up');
  return <div className="wide-page"><PageHeading title={pageTitles.sync}>
    <LinkButton href="/sync" icon="sync">רענון מצב</LinkButton>
    {!running && <Action view={view} action="/sync" variant="primary">סנכרון עכשיו</Action>}
  </PageHeading>
    <Flash view={view} />
    <section className="panel" aria-labelledby="sync-connection"><div className="panel-heading"><h2 id="sync-connection">חיבור ל־WhatsApp</h2><Badge value={connectionLabels[view.connection.state]} /></div>
      <dl className="detail-list"><div><dt>סנכרון אחרון</dt><dd><Stamp at={view.connection.lastSyncAt} /></dd></div></dl>
      {view.connection.errorCode && <code dir="ltr">{view.connection.errorCode}</code>}
    </section>
    <section aria-labelledby="sync-history" className="section"><h2 id="sync-history">פעולות סנכרון</h2>
      {view.runs.length ? <ul className="records">{view.runs.map(run => <li className="record record--sync" key={run.id}>
        <div><strong>התחלה</strong><Stamp at={run.startedAt} /></div><div><strong>סיום</strong><Stamp at={run.finishedAt} /></div>
        <div><strong>הודעות שעודכנו</strong><span>{numberFormatter.format(run.messageCount)}</span></div>
        <div><Badge value={syncLabels[run.state]} />{run.errorCode && <code dir="ltr">{run.errorCode}</code>}</div>
      </li>)}</ul> : <Empty title="עדיין אין פעולות סנכרון" text="אפשר להפעיל סנכרון כדי לקלוט הודעות חדשות." icon="sync" />}
    </section>
  </div>;
}

function PolicyForm({ view, policy, conversation }: { view: SettingsView; policy: ContactPolicy; conversation: Conversation }) {
  const expiry = policy.autoUntil === undefined ? undefined : new Date(policy.autoUntil);
  const until = expiry && Number.isFinite(expiry.valueOf()) ? expiry.toISOString().slice(0, 16) : '';
  return <details className="policy"><summary><Avatar title={conversation.title} size="small" /><strong dir="auto">{conversation.title}</strong>
    <Badge value={policy.autoReply ? ['מענה מוגדר', 'caution'] : ['אישור ידני', 'neutral']} /></summary>
    <PostForm view={view} action={localPath('/settings/policies', policy.id)} className="fields">
      <label className="checkbox"><input name="readAllowed" type="checkbox" value="true" defaultChecked={policy.readAllowed} /> אישור לקרוא את תוכן השיחה</label>
      <label className="checkbox"><input name="autoReply" type="checkbox" value="true" defaultChecked={policy.autoReply} /> אישור לשלוח ללא אישור פרטני בשיחה זו</label>
      <div className="field-row">
        <label className="field">מכסת שליחות ביום<input name="maxPerDay" type="number" min="1" max="20" defaultValue={policy.maxPerDay} required /></label>
        <label className="field">תוקף ההרשאה לפי UTC<input name="autoUntil" type="datetime-local" dir="ltr" defaultValue={until} /></label>
      </div>
      <p className="form-hint">במענה ללא אישור פרטני יש להגדיר תוקף של עד 30 יום.</p>
      <label className="field">סגנון המענה<textarea name="style" dir="auto" defaultValue={policy.style} rows={2} maxLength={2000} /></label>
      <div><Button variant="primary">שמירת מדיניות</Button></div>
    </PostForm>
  </details>;
}

function Settings({ view }: { view: SettingsView }) {
  const qr = view.qrDataUrl?.match(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/u)?.[0];
  return <div className="wide-page settings-page"><PageHeading title={pageTitles.settings} />
    <Flash view={view} />
    <nav aria-label="נושאי הגדרות" className="settings-nav">
      <a href="#pairing">חיבור WhatsApp</a><a href="#policies">מדיניות שיחות</a><a href="#users">משתמשים</a><a href="#security">אימות דו־שלבי</a><a href="#backup">גיבוי ושחזור</a>
    </nav>
    <section id="pairing" className="panel settings-section" aria-labelledby="pairing-title">
      <div className="panel-heading"><h2 id="pairing-title">חיבור WhatsApp</h2><Badge value={connectionLabels[view.connection.state]} /></div>
      {qr && <div className="pairing"><img src={qr} alt="קוד QR לקישור מכשיר ב־WhatsApp" width="192" height="192" loading="lazy" />
        <p>ב־WhatsApp בטלפון, פותחים מכשירים מקושרים ובוחרים קישור מכשיר. סורקים את הקוד שמוצג כאן.</p></div>}
      {view.demo && <p className="form-hint">החיבור הפעיל משתמש בהודעות לדוגמה.</p>}
      {view.connection.errorCode && <p><code dir="ltr">{view.connection.errorCode}</code></p>}
      <div className="actions">
        <Action view={view} action="/settings/whatsapp/connect" variant="primary" icon="sync">חיבור WhatsApp</Action>
        <LinkButton href="/settings#pairing">רענון מצב</LinkButton>
        <Action view={view} action="/settings/whatsapp/disconnect">ניתוק זמני</Action>
      </div>
      <details className="danger-details"><summary>ביטול קישור המכשיר</summary><p>לחיבור הבא יהיה צורך לסרוק קוד חדש.</p>
        <Action view={view} action="/settings/whatsapp/logout" variant="danger">ביטול קישור המכשיר</Action>
      </details>
    </section>
    <section id="policies" className="panel settings-section" aria-labelledby="policies-title">
      <h2 id="policies-title">מדיניות שיחות</h2><p className="section-description">כאן קובעים מי יכול לקרוא שיחה ומתי אפשר לשלוח מענה ללא אישור פרטני.</p>
      {view.policies.length ? view.policies.map(({ policy, conversation }) => <PolicyForm key={policy.id} view={view} policy={policy} conversation={conversation} />) : <p className="form-hint">אין שיחות להגדרה.</p>}
      <MoreLink path="/settings" cursor={view.nextCursor} />
    </section>
    <section id="users" className="panel settings-section" aria-labelledby="users-title">
      <h2 id="users-title">משתמשים</h2>
      <ul className="compact-list user-list">{view.users.map(user => <li key={user.id}>
        <div className="record-contact"><Avatar title={user.username} size="small" /><div><strong dir="auto">{user.username}</strong><span>{user.role === 'owner' ? 'ניהול' : 'עוזר'}</span></div></div>
        {user.id !== view.viewer?.id && <details className="user-action"><summary>ביטול גישה</summary>
          <Action view={view} action={localPath('/settings/users', user.id, 'revoke')} variant="danger">ביטול הגישה למשתמש</Action>
        </details>}
      </li>)}</ul>
      <h3>הוספת משתמש</h3>
      <PostForm view={view} action="/settings/users" className="fields">
        <div className="field-row">
          <label className="field">שם משתמש<input name="username" autoComplete="off" dir="auto" required /></label>
          <label className="field">סיסמה<input type="password" autoComplete="new-password" name="password" dir="ltr" required /></label>
          <label className="field">הרשאה<select name="role" defaultValue="agent"><option value="agent">עוזר</option><option value="owner">ניהול</option></select></label>
        </div>
        <div><Button variant="primary">הוספת משתמש</Button></div>
      </PostForm>
    </section>
    <section id="security" className="panel settings-section" aria-labelledby="security-title">
      <div className="panel-heading"><h2 id="security-title">אימות דו־שלבי</h2><Badge value={view.totpEnabled ? ['פעיל', 'good'] : ['כבוי', 'neutral']} /></div>
      {!view.totpEnabled && <>
        <p className="section-description">אימות דו־שלבי מוסיף קוד מאפליקציית אימות לכניסה לחשבון הניהול.</p>
        <Action view={view} action="/settings/totp/setup" icon="lock">{view.totpSetup ? 'יצירת מפתח חדש' : 'הגדרת אימות דו־שלבי'}</Action>
        {view.totpSetup && <div className="totp-setup">
          <p>מוסיפים את המפתח לאפליקציית האימות ומזינים את הקוד שמופיע בה.</p>
          <dl className="detail-list"><div><dt>מפתח הגדרה</dt><dd><code className="secret" dir="ltr">{view.totpSetup.secret}</code></dd></div></dl>
          {view.totpSetup.uri.startsWith('otpauth://') && <a className="text-link" href={view.totpSetup.uri}>פתיחה באפליקציית האימות</a>}
          <PostForm view={view} action="/settings/totp/enable" className="fields">
            <label className="field">קוד אימות<input name="code" autoComplete="one-time-code" inputMode="numeric" dir="ltr" pattern="[0-9]{6}" maxLength={6} required /></label>
            <div><Button variant="primary">הפעלת אימות דו־שלבי</Button></div>
          </PostForm>
        </div>}
      </>}
    </section>
    <section id="backup" className="panel settings-section" aria-labelledby="backup-title">
      <h2 id="backup-title">גיבוי ושחזור</h2>
      <dl className="detail-list usage-list">
        <div><dt>נתוני האפליקציה</dt><dd>{sizeLabel(view.usage.databaseBytes)}</dd></div>
        <div><dt>מדיה</dt><dd>{sizeLabel(view.usage.mediaBytes)}</dd></div>
      </dl>
      <p className="section-description">הגיבוי המוצפן כולל שיחות, הודעות טקסט, טיוטות ומדיניות. תמונות, משתמשים, מפתחות כניסה ומפתחות קישור ל־WhatsApp מחוץ לקובץ.</p>
      <p className="section-description">שומרים את מפתח השחזור בנפרד מהגיבוי המוצפן.</p>
      <Action view={view} action="/settings/backup" icon="download">הורדת גיבוי מוצפן</Action>
      <details className="danger-details"><summary>שחזור מגיבוי</summary>
        <p>השחזור ממזג את הנתונים ומכבה הרשאות לשליחה ללא אישור פרטני.</p>
        <PostForm view={view} action="/settings/restore" className="fields">
          <label className="field">תוכן קובץ הגיבוי<textarea name="backup" rows={5} required dir="ltr" spellCheck={false} /></label>
          <label className="field">מפתח שחזור<input name="backupKey" type="password" required dir="ltr" autoComplete="off" /></label>
          <div><Button variant="danger" icon="upload">שחזור מגיבוי</Button></div>
        </PostForm>
      </details>
    </section>
  </div>;
}

function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${numberFormatter.format(bytes)} בייט`;
  const sizes = [{ limit: 1024 ** 3, symbol: 'GiB' }, { limit: 1024 ** 2, symbol: 'MiB' }, { limit: 1024, symbol: 'KiB' }];
  const unit = sizes.find(size => bytes >= size.limit);
  return unit ? `${numberFormatter.format(Math.round(bytes / unit.limit * 10) / 10)} ${unit.symbol}` : `${bytes}`;
}

function Import({ view }: { view: Extract<PageView, { page: 'import' }> }) {
  const chatPath = localPath('/chats', view.conversation.id);
  return <div className="wide-page import-page">
    <PageHeading title={pageTitles.import}><LinkButton href={chatPath} icon="back">חזרה לשיחה</LinkButton></PageHeading>
    <Flash view={view} />
    <section className="panel" aria-labelledby="import-conversation">
      <div className="record-contact"><Avatar title={view.conversation.title} /><div><h2 id="import-conversation" dir="auto">{view.conversation.title}</h2><span>יעד הייבוא</span></div></div>
      {view.importToken && view.preview ? <div className="import-preview">
        <h3>תצוגה מקדימה</h3>
        {view.importCount !== undefined && <p className="form-hint">בארכיון נמצאו {numberFormatter.format(view.importCount)} הודעות.</p>}
        {view.preview.length ? <>
          <p className="form-hint">התצוגה כוללת עד 50 הודעות. האישור מייבא את כל ההודעות שנמצאו בקובץ.</p>
          <ol className="messages">{view.preview.slice(0, 50).map(message => <MessageBubble key={message.id} message={message} />)}</ol>
        </> : <p className="form-hint">אין הודעות להצגה בתצוגה המקדימה.</p>}
        <div className="actions">
          <PostForm view={view} action={`${chatPath}/import/confirm`}>
            <input type="hidden" name="importToken" value={view.importToken} /><Button variant="primary" icon="upload">אישור הייבוא</Button>
          </PostForm>
          <LinkButton href={`${chatPath}/import`}>בחירת תוכן אחר</LinkButton>
        </div>
      </div> : <PostForm view={view} action={`${chatPath}/import/preview`} className="fields import-form">
        <label className="field">השם שלך בקובץ הייצוא<span className="field-hint">מזינים את השם כפי שהוא מופיע בהודעות. אם יש כמה שמות, מפרידים אותם בפסיקים.</span>
          <input name="selfNames" type="text" dir="auto" required />
        </label>
        <label className="field">תוכן השיחה המיוצאת<span className="field-hint">מדביקים טקסט מ־WhatsApp עם תאריכים בפורמט <bdi dir="ltr">DD/MM/YYYY</bdi>. עד 5,000 הודעות ו־1 MiB.</span>
          <textarea name="archive" rows={9} dir="auto" required spellCheck={false} />
        </label>
        <div><Button variant="primary">תצוגה מקדימה</Button></div>
      </PostForm>}
    </section>
  </div>;
}

function ErrorPage({ status, message, isSignedIn }: { status: number; message: string; isSignedIn: boolean }) {
  return <div className="wide-page error-page"><PageHeading title={status === 403 ? 'אין גישה לדף' : status === 404 ? 'הדף לא נמצא' : 'לא ניתן להשלים את הפעולה'} />
    <p dir="auto">{message}</p><LinkButton href={isSignedIn ? '/inbox' : '/login'} variant="primary" icon="back">{isSignedIn ? 'לתיבת נכנס' : 'למסך הכניסה'}</LinkButton>
  </div>;
}

function ActivePage({ view }: { view: Exclude<PageView, { page: 'login' }> }) {
  switch (view.page) {
    case 'inbox':
    case 'chats': return <ListPage view={view} />;
    case 'chat': return <Chat view={view} />;
    case 'approvals': return view.viewer?.role === 'owner' ? <Approvals view={view} /> : <ErrorPage status={403} message="הדף זמין לחשבון ניהול." isSignedIn={!!view.viewer} />;
    case 'outbox': return <Outbox view={view} />;
    case 'sync': return <Sync view={view} />;
    case 'settings': return view.viewer?.role === 'owner' ? <Settings view={view} /> : <ErrorPage status={403} message="הדף זמין לחשבון ניהול." isSignedIn={!!view.viewer} />;
    case 'import': return <Import view={view} />;
    case 'error': return <ErrorPage status={view.status} message={view.message} isSignedIn={!!view.viewer} />;
  }
}

export function renderPage(view: PageView): string {
  const title = view.page === 'chat' ? view.conversation.title : pageTitles[view.page];
  return '<!doctype html>' + renderToStaticMarkup(<html lang="he" dir="rtl">
    <head>
      <meta charSet="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <meta name="theme-color" content="#163e38" />
      <title>{`${title} | Instinct`}</title>
      <link rel="stylesheet" href="/assets/app.css" />
      {view.page === 'chat' && <script src="/assets/app.js" defer />}
    </head>
    <body>
      <a className="skip-link" href="#main">דילוג לתוכן</a>
      {view.page === 'login' ? <Login view={view} /> : view.viewer ? <div className="app-shell"><Sidebar view={view} /><main id="main" className="app-main"><ActivePage view={view} /></main></div> : <main id="main" className="standalone"><ActivePage view={view} /></main>}
    </body>
  </html>);
}
