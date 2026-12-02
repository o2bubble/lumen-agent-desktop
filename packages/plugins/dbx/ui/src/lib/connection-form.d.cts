// 给 TS 侧的类型声明（实现见 connection-form.cjs，测试见 connection-form.test.mjs）

export interface EngineMeta {
  /** 引擎 id，同时是提交给 /api/connections/add 的 dbType。 */
  id: string;
  name: string;
  /** 文件型为 null。 */
  defaultPort: number | null;
  defaultUser: string;
  defaultDatabase: string | null;
  /** 文件型数据库：host 字段填的是文件路径。 */
  file: boolean;
  /** 给用户的一句提示，说明这个引擎容易踩的坑。 */
  note: string;
}

export interface ConnectionForm {
  engineId: string;
  name: string;
  host: string;
  port: string;
  username: string;
  password: string;
  database: string;
  tls: string;
  ssh: boolean;
  sshHost: string;
  sshPort: string;
  sshUser: string;
  sshKeyPath: string;
}

export interface FieldState {
  hostLabel: string;
  hostPlaceholder: string;
  showPort: boolean;
  showCredentials: boolean;
  showDefaultDatabase: boolean;
  showTls: boolean;
  showSsh: boolean;
  disabled: string[];
}

/** 逐字段错误；合法返回 {}。 */
export type ConnectionFieldErrors = Partial<
  Record<"name" | "host" | "port" | "sshHost" | "sshPort" | "sshUser" | "sshKeyPath", string>
>;

export interface AddConnectionPayload {
  name: string;
  dbType: string;
  host: string;
  port: number;
  username?: string;
  password?: string;
  database?: string;
}

export const ENGINES: EngineMeta[];
export const ENGINE_IDS: string[];
export const PORT_MIN: number;
export const PORT_MAX: number;

export function engineOf(id: string | undefined | null): EngineMeta;
export function fieldState(engineId: string): FieldState;
export function applyEngineChange(prev: ConnectionForm, engineId: string): ConnectionForm;
export function validateConnection(form: Partial<ConnectionForm>): ConnectionFieldErrors;
export function toAddPayload(form: Partial<ConnectionForm>): AddConnectionPayload;
export function emptyForm(engineId?: string): ConnectionForm;
