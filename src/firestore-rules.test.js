import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { EMOJIS } from './utils/reactions.js';

const rules = readFileSync('firestore.rules', 'utf8');
const block = (name) => {
  const start = rules.indexOf(`match /${name}/`);
  return rules.slice(start, rules.indexOf('\n    }\n', start));
};

describe('firestore.rules: isAdmin helper (CA02, CT02, RF02)', () => {
  it('define helper isAdmin com checagem de Custom Claim e e-mail verificado do autor', () => {
    expect(rules).toContain('function isAdmin()');
    expect(rules).toContain('request.auth.token.admin == true');
    expect(rules).toContain('request.auth.token.email_verified == true');
    expect(rules).toContain("request.auth.token.email in ['nfgbrentano@gmail.com', 'natanaelfernando@outlook.com']");
  });
});

describe('firestore.rules: collection_poems (CA10 & CT10)', () => {
  const b = block('collection_poems');
  it('leitura pública permitida para montagem de coleções', () => {
    expect(b).toMatch(/allow read: if true;/);
  });
  it('escrita restrita a usuário administrador (impede gravação anônima ou não-admin)', () => {
    expect(b).toMatch(/allow write: if isAdmin\(\);/);
    expect(b).not.toMatch(/allow write[^;]*if true/);
  });
});

describe('firestore.rules: poems', () => {
  const b = block('poems');
  it('CA08 & CT08: leitura anônima restrita a status published ou administrador', () => {
    expect(b).toContain("resource.data.status == 'published' || isAdmin()");
  });
  it('CA08 & CT08: escrita restrita a administrador', () => {
    expect(b).toContain('allow write: if isAdmin();');
  });
});

describe('firestore.rules: push_subscriptions', () => {
  const b = block('push_subscriptions');
  it('leitura restrita a administrador', () => {
    expect(b).toMatch(/allow read, update: if isAdmin\(\);/);
    expect(b).not.toMatch(/allow read[^;]*if true/);
  });
  it('create valida ID, campos, chaves e allowlist de provedores Web Push (anti-SSRF)', () => {
    expect(b).toContain("matches('^[0-9a-f]{64}$')");
    expect(b).toContain("hasOnly(['user_id', 'subscription'])");
    expect(b).toContain('fcm\\\\.googleapis\\\\.com');
    expect(b).toContain("hasOnly(['p256dh', 'auth'])");
    expect(b).toContain("allow delete: if isAdmin() || subId.matches('^[0-9a-f]{64}$');");
    expect(b).not.toContain('allow delete: if true;');
  });
});

describe('firestore.rules: poem_reactions (RF03, CA03, CT03)', () => {
  const b = block('poem_reactions');
  it('mantém leitura pública', () => {
    expect(b).toMatch(/allow read: if true/);
  });
  it('create valida campos, lista de emojis e ID determinístico SHA-256 (RF06)', () => {
    expect(b).toContain('match /poem_reactions/{reactionId}');
    expect(b).toContain("hasOnly(['poem_id', 'emoji', 'session_id'])");
    EMOJIS.forEach(e => expect(b).toContain(`'${e}'`));
    expect(b).toContain('session_id.size() <= 64');
    expect(b).toContain('reactionId == hashing.sha256(');
    expect(b).toContain('.toHexString().lower()');
  });
  it('RF03, CA03 & CT03: remoção e atualização restritas exclusivamente a administrador (sem delete público)', () => {
    expect(b).toMatch(/allow update, delete: if isAdmin\(\);/);
    expect(b).not.toMatch(/allow delete: if true/);
  });
});

describe('firestore.rules: error_logs (CA13, CA14, CT13, CT14)', () => {
  const b = block('error_logs');
  it('CT13 & CA13: leitura, atualização e exclusão restritas a administrador', () => {
    expect(b).toMatch(/allow read, update, delete: if isAdmin\(\);/);
    expect(b).not.toMatch(/allow read[^;]*if true/);
  });
  it('CT14 & CA14: create valida campos exatos, status open e limites de tamanho', () => {
    expect(b).toContain("hasOnly(['source', 'category', 'severity', 'message', 'stack', 'route_or_task', 'fingerprint', 'context', 'user_agent', 'status', 'created_at'])");
    expect(b).toContain("request.resource.data.status == 'open'");
    expect(b).toContain('request.resource.data.message.size() <= 1000');
    expect(b).toContain('request.resource.data.stack.size() <= 4000');
    expect(b).toContain('request.resource.data.context.size() <= 2000');
    expect(b).toContain("request.resource.data.created_at.matches('^\\\\d{4}-\\\\d{2}-\\\\d{2}T");
  });
});

describe('firestore.rules: poem_comments', () => {
  const b = block('poem_comments');
  it('valida tipo e limite de tamanho para poem_id e created_at ISO', () => {
    expect(b).toContain('request.resource.data.poem_id is string');
    expect(b).toContain('request.resource.data.poem_id.size() <= 128');
    expect(b).toContain('request.resource.data.created_at is string');
    expect(b).toContain("request.resource.data.created_at.matches('^\\\\d{4}-\\\\d{2}-\\\\d{2}T");
  });
});

describe('firestore.rules: subscribers (RF02 / CA02)', () => {
  const b = block('subscribers');
  it('CT02 & CA02: leitura, criação, atualização e exclusão restritas exclusivamente a administrador', () => {
    expect(b).toMatch(/allow create: if isAdmin\(\);/);
    expect(b).toMatch(/allow read, update, delete: if isAdmin\(\);/);
    expect(b).not.toMatch(/allow read[^;]*if true/);
    expect(b).not.toMatch(/allow update[^;]*if true/);
    expect(b).not.toContain("hasOnly(['email', 'created_at'])");
  });
});

describe('firestore.rules: page_views e email_campaign_logs (CA02, RF02)', () => {
  it('page_views restringe leitura a administrador e exige schema estrito na criação anônima', () => {
    const b = block('page_views');
    expect(b).toMatch(/allow read, update, delete: if isAdmin\(\);/);
    expect(b).not.toMatch(/allow create: if true;/);
    expect(b).toContain("hasOnly(['page', 'poem_id', 'ip_hash', 'country', 'user_agent', 'referrer', 'created_at'])");
    expect(b).toContain("hasAll(['page', 'poem_id', 'ip_hash', 'country', 'user_agent', 'referrer', 'created_at'])");
    expect(b).toContain('request.resource.data.page.size() <= 300');
    expect(b).toContain('request.resource.data.poem_id.size() <= 128');
    expect(b).toContain('request.resource.data.ip_hash.size() <= 64');
    expect(b).toContain('request.resource.data.country.size() <= 10');
    expect(b).toContain('request.resource.data.user_agent.size() <= 300');
    expect(b).toContain('request.resource.data.referrer.size() <= 300');
    expect(b).toContain('request.resource.data.created_at.size() <= 40');
  });

  it('email_campaign_logs restringe leitura e escrita a administrador', () => {
    const b = block('email_campaign_logs');
    expect(b).toMatch(/allow read, write: if isAdmin\(\);/);
  });
});

describe('push.js unsubscribe', () => {
  const deleteDoc = vi.fn();
  const getDocs = vi.fn();
  beforeEach(() => {
    vi.resetModules();
    deleteDoc.mockReset();
    getDocs.mockReset();
    vi.doMock('./utils/firebase.js', () => ({ db: {}, getFirebaseAuth: vi.fn() }));
    vi.doMock('firebase/firestore', () => ({
      setDoc: vi.fn(), getDocs, deleteDoc,
      doc: (_db, col, id) => ({ col, id }),
    }));
  });

  it('remove pelo ID SHA-256 do endpoint sem consultar o Firestore', async () => {
    const { pushManager, subscriptionDocId } = await import('./utils/push.js');
    const endpoint = 'https://push.example.com/abc';
    const unsubscribe = vi.fn();
    vi.spyOn(pushManager, 'isSupported').mockReturnValue(true);
    vi.spyOn(pushManager, 'getSubscription').mockResolvedValue({ unsubscribe, toJSON: () => ({ endpoint }) });
    await pushManager.unsubscribe();
    const id = await subscriptionDocId(endpoint);
    expect(id).toMatch(/^[0-9a-f]{64}$/);
    expect(deleteDoc).toHaveBeenCalledWith({ col: 'push_subscriptions', id });
    expect(getDocs).not.toHaveBeenCalled();
  });
});

describe('deploy.yml', () => {
  it('executa os testes após o build e antes de publicar', () => {
    const y = readFileSync('.github/workflows/deploy.yml', 'utf8');
    const t = y.indexOf('npm test -- --run');
    expect(t).toBeGreaterThan(y.indexOf('npm run build'));
    expect(t).toBeLessThan(y.indexOf('upload-pages-artifact'));
  });
});
