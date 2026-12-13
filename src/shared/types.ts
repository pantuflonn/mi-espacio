/** Shapes the API returns, shared by the server and the browser. */

export type SortMode = "manual" | "name" | "recent";

export interface FolderDTO {
  id: string;
  name: string;
  /** The folder it is inside (null: it is on Inicio). */
  parentId: string | null;
  hasCover: boolean;
  coverVersion: number | null;
  /** Its own documents (not those of the folders inside it). */
  documentCount: number;
  /** Folders right inside it. */
  folderCount: number;
  createdAt: number;
  updatedAt: number;
  /** From Inicio down to it (only when one folder is asked for). */
  path?: { id: string; name: string }[];
  /** «Facultad › Cálculos» (one folder, all folders, search). */
  pathName?: string;
}

/** What is in Ajustes › Papelera: a folder (with what went with it) or a document. */
export interface TrashItemDTO {
  kind: "folder" | "document";
  id: string;
  name: string;
  ext?: string;
  /** Where it was: «Facultad › Cálculos», or null for a folder that was on Inicio. */
  place: string | null;
  deletedAt: number;
  /** With «Vaciar sola» on: when it goes for good. */
  expiresAt: number | null;
  /** A folder: what went with it. */
  documents?: number;
  folders?: number;
}

export interface TrashDTO {
  items: TrashItemDTO[];
  /** «Vaciar sola»: what is older than `days` goes for good (off until turned on). */
  autoEmpty: boolean;
  days: number;
}

export interface DocumentDTO {
  id: string;
  folderId: string;
  folderName?: string;
  title: string;
  ext: string;
  /** File name as stored in Drive and as WordCraft sees it: `${title}.${ext}`. */
  fileName: string;
  size: number;
  /** WordCraft edits it (text documents). */
  editable: boolean;
  /** text: WordCraft · tierlist / pizarra: the app's own editors · file: shown only (PDF, PNG). */
  kind: "text" | "tierlist" | "pizarra" | "file";
  keepsFormatting: boolean;
  contentVersion: number;
  hasCover: boolean;
  coverVersion: number | null;
  createdAt: number;
  updatedAt: number;
  contentUpdatedAt: number;
  lastOpenedAt: number | null;
  /** Local mode: where it is kept (this PC, Drive, both). Absent in Drive mode (always Drive). */
  storage?: DocStorageDTO;
}

export type ThemePref = "light" | "dark" | "system";

export interface ProfileDTO {
  /** The name shown in the app and signed on comments: the user's own choice, else the account's. */
  displayName: string;
  /** The photo to show: the user's own (kept in storage), the Google account's, or none. */
  avatarUrl: string | null;
  hasOwnAvatar: boolean;
}

export type ConnectionState = "connected" | "disconnected" | "error" | "unconfigured" | "soon";
export type ConnectionId = "google-drive" | "gmail" | "google-classroom" | "outlook" | "discord" | "steam";

/** One external service as the Conexiones page shows it; every field comes from the account's real state. */
export interface ConnectionDTO {
  id: ConnectionId;
  name: string;
  group: "google" | "microsoft" | "personal";
  description: string;
  state: ConnectionState;
  account: { id: string | null; name: string; url: string | null; avatarUrl: string | null } | null;
  /** What the app may do with it, in plain words. */
  permissions: string[];
  error: string | null;
  /** What is missing for it to work (state "unconfigured"). */
  setup: string | null;
  connectedAt: number | null;
  /** Where «Conectar» goes (a page that redirects to the service), or null. */
  connectUrl: string | null;
  canDisconnect: boolean;
  /** Disconnecting also withdraws the permission at the service. */
  revokesAtProvider: boolean;
  /** Steam and Discord: shown on the public profile. */
  showOnProfile?: boolean;
  /** Google Drive in local mode: copies of the documents. */
  drive?: { saveAll: boolean; primary: boolean; inDrive: number; pending: number; errors: number };
}

export type StorageChoice = "local" | "drive" | "both";

/** Where a document is kept (local mode): this PC, Google Drive, or both, and how its Drive copy is doing. */
export interface DocStorageDTO {
  choice: StorageChoice;
  /** What applies: «Guardar todos en Drive» turns «local» into «both». */
  effective: StorageChoice;
  drive: { status: "synced" | "pending" | "error" | "conflict" | null; error: string | null; syncedAt: number | null; hasCopy: boolean };
}

export interface PublicProfileDTO {
  id: string;
  /** Unique, public, chosen by the person (shown as @username). */
  username: string;
  displayName: string;
  avatarUrl: string | null;
  /** The banner, which covers the whole profile card: an image the owner chose, and/or a color (#rrggbb). */
  bannerUrl: string | null;
  bannerColor: string | null;
  /** The banner is a video (MP4 or WebM) that plays on a loop, not an image. */
  bannerVideo: boolean;
  /** The background around the card on the profile page: an image and/or a color; null: the theme's. */
  backgroundUrl: string | null;
  backgroundColor: string | null;
  /** The background is a video (MP4 or WebM) that plays on a loop, not an image. */
  backgroundVideo: boolean;
  bio: string;
  memberSince: number;
  followers: number;
  following: number;
  isMe: boolean;
  iFollow: boolean;
  followsMe: boolean;
  /** Private profile: only those who follow it (after a request the owner accepts) see the rest. */
  private: boolean;
  /** Whether the viewer sees the whole profile; if not, bio, accounts and documents come empty. */
  canSee: boolean;
  /** The viewer asked to follow this (private) profile and the owner hasn't answered yet. */
  requested: boolean;
  /** This person asked to follow the viewer. */
  requestsMe: boolean;
  blockedByMe: boolean;
  /** Your own profile: requests to follow you waiting for an answer. */
  pendingRequests: number;
  /** Only for the administrator: the account is suspended. */
  suspended?: boolean;
  connections: { id: "steam" | "discord"; name: string; url: string | null; avatarUrl: string | null }[];
  showcase: ShowcaseItemDTO[];
}

/** A document someone shows on their profile through one of its folders. */
export interface ShelfDocDTO {
  id: string;
  title: string;
  ext: string;
  folderId: string;
  folderName: string;
  coverUrl: string | null;
  updatedAt: number;
}

export interface ShelfFolderDTO {
  id: string;
  name: string;
  coverUrl: string | null;
  documents: ShelfDocDTO[];
  /** Only for the owner: they chose which documents of it are shown (otherwise, all). */
  chosen?: boolean;
}

/** The profile's Documentos / Carpetas panel: the folders the owner chose to show, with their documents. */
export interface ShelfDTO {
  folders: ShelfFolderDTO[];
}

export interface FollowRequestDTO extends PersonDTO {
  requestedAt: number;
}

/** One notice in the inbox (the bell at the top right). */
export interface InboxItemDTO {
  id: string;
  /** follow: started following you · request: asks to · comment: on a document you show · reply: to a comment of yours. */
  kind: "follow" | "request" | "comment" | "reply";
  at: number;
  person: { id: string; name: string; username: string; avatarUrl: string | null };
  /** Where a click takes you: their profile, or the document in the reading view. */
  href: string;
  docTitle?: string;
  text?: string;
}

export interface InboxDTO {
  /** False without the cloud (no Google account on this PC): no bell. */
  available: boolean;
  items: InboxItemDTO[];
  /** Up to when everything counts as seen, on this PC (ms). */
  seenAt: number;
  unread: number;
}

export type ReportReason = "spam" | "acoso" | "inapropiado" | "suplantacion" | "otro";

/** A report, as the administrator sees it. */
export interface ReportDTO {
  id: string;
  reason: ReportReason;
  details: string;
  createdAt: number;
  status: "open" | "dismissed" | "resolved";
  reporter: { id: string; name: string; username: string };
  target: { id: string; name: string; username: string; suspended: boolean; isAdmin: boolean };
  /** A reported comment: what it said when it was reported, and whether it is still there. */
  comment: { id: string | null; body: string; live: boolean; ownerId: string | null; docId: string | null } | null;
}

export interface SuspendedDTO {
  id: string;
  name: string;
  username: string;
  since: number;
  reason: string;
}

export interface ShowcaseItemDTO {
  id: string;
  title: string;
  ext: string;
  hasCover: boolean;
  coverUrl: string | null;
  updatedAt: number;
}

/** A place in a document, as WordCraft's engine names it (`Pos`): story, paragraph path, character offset. */
export interface StoryPos {
  story: "body" | { part: number };
  path: number[];
  off: number;
}

/** The fragment a comment is about: its two ends and the text it covered when it was written. */
export interface CommentAnchor {
  start: StoryPos;
  end: StoryPos;
  quote: string;
}

/** A comment on a document in someone's Favoritos. Kept by the app, never inside the document. */
export interface FavoriteCommentDTO {
  id: string;
  parentId: string | null;
  author: { id: string; name: string; avatarUrl: string | null };
  body: string;
  anchor: CommentAnchor | null;
  createdAt: number;
  mine: boolean;
  canDelete: boolean;
}

export interface PersonDTO {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  isMe: boolean;
  iFollow: boolean;
  private: boolean;
  /** The viewer asked to follow them and they haven't answered yet. */
  requested: boolean;
}

export interface SessionDTO {
  user: { id: string; email: string; name: string; picture: string | null };
  profile: ProfileDTO;
  storageMode: "drive" | "local" | "online";
  /**
   * Online: where this account keeps its documents (`device`: a folder of this computer, opened by
   * the browser; `drive`: Google Drive), or null until chosen. Drive mode: always `drive`.
   */
  storageWhere: "device" | "drive" | null;
  drive: { connected: boolean; account: string | null };
  gmail: { connected: boolean; account: string | null };
  autosaveMs: number;
  editorEmbed: "page" | "iframe";
  theme: ThemePref;
  /** The sidebar stays hidden at the left edge and slides in when the mouse reaches it (like the Windows taskbar). */
  sidebarAutoHide: boolean;
  /** On the profile pages the top bar is transparent and the profile's background covers it too. */
  profileTopbarClear: boolean;
  /** Ajustes › Apariencia › videos of the profiles (banner and background) stay on their first frame. */
  profileVideosStill: boolean;
  /** Ajustes › Seguridad › PIN: asked when the app opens and before the important changes. */
  pinEnabled: boolean;
  /** Ajustes › Papelera › «Vaciar sola» (what is there more than 7 days goes for good). */
  trashAutoEmpty: boolean;
  /** Whether the PIN can be turned on here (it needs the Google account to get back in if forgotten). */
  pinAvailable: boolean;
  /** google: people sign in with Google; none: local mode, the app opens for this PC's user. */
  login: "google" | "none";
  /**
   * The person has their own account (Google): email, profile, people. True whenever login is
   * google, and in the desktop app, which opens directly with the PC's account.
   */
  account: boolean;
  /** The desktop app: it opens directly with this PC's account, without a sign-in screen or sessions. */
  desktop: boolean;
  /** Modo local (desktop app, 0.4.1): the PC's Usuario local, without a Google account nor the social side. */
  guest: boolean;
  /** The installed version of the desktop app (Ajustes › Acerca de); null in a browser or in development. */
  appVersion: string | null;
  /**
   * The desktop app's Google account (Supabase): required to use the app, and kept on this PC until
   * the person closes it. People, follows and search come from the cloud while it's on.
   */
  cloud: { required: boolean; connected: boolean; email: string | null };
  /** Documentos › Miiseik documentos › <account> (desktop app): the documents as ordinary files. */
  pcFolder: string | null;
  /** The administrator: the only account that configures the app's services, sign-up and moderation. */
  isAdmin: boolean;
  username: string;
  googleConfigured: boolean;
  /** «Guardar todos los documentos también en Drive» (local mode). */
  driveSaveAll: boolean;
  /** With accounts: the person already chose their name (and photo) in Mi espacio; until then the app asks. */
  profileSetup: boolean;
}

/** The social side in the cloud (desktop app): whether the person entered, and with which account. */
/** An account of this PC, for the entrance and «Cambiar de cuenta» (desktop app). */
export interface AccountChoiceDTO {
  id: string;
  name: string;
  email: string;
  avatarUrl: string | null;
  /** The one in use now. */
  current: boolean;
  /** Its session is kept on this PC: switching to it asks nothing. */
  signedIn: boolean;
}

export interface SocialStatusDTO {
  /** Available here (the desktop app). */
  enabled: boolean;
  /** Entering with Google is required to use the app (the desktop app, since 2-dic). */
  required: boolean;
  connected: boolean;
  /** The Google account they entered with. */
  email: string | null;
  /** Their @username in the cloud (may differ from the one on this PC if someone had it). */
  username: string | null;
  avatarUrl: string | null;
  /** The session expired or was withdrawn: they have to enter again. */
  error: string | null;
  /** This app is older than what the cloud asks for: update it to use the social side. */
  update: { required: boolean; minVersion: string | null; version: string | null };
}

export interface RevisionDTO {
  id: string;
  modifiedTime: number;
  size: number;
  keepForever: boolean;
}

export interface ApiErrorBody {
  error: string;
  message: string;
  [key: string]: unknown;
}
