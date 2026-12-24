import { listDocs, countDocs, getDocById, insertDocs, updateDocById } from './data.js';
import { escapeHtml, unwrapSafeHTML } from '../../utils/html.js';

/**
 * Escapa uma célula CSV e neutraliza prefixos de fórmula (CSV Formula Injection).
 * @param {unknown} value
 * @returns {string}
 */
export function escapeCsvCell(value) {
  let str = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

/**
 * Constrói o conteúdo CSV seguro da lista de assinantes.
 * @param {Array<object>} [subs]
 * @returns {string}
 */
export function buildSubscribersCsv(subs = []) {
  const header = 'Email,Ativo,Data Inscrição,Data Saída';
  const rows = (Array.isArray(subs) ? subs : []).map(s =>
    [s.email, s.active, s.created_at, s.unsubscribed_at || ''].map(escapeCsvCell).join(',')
  );
  return [header, ...rows].join('\n');
}

export function normalizeSubscriberEmail(email) {
  return String(email || '').trim().toLowerCase();
}

const PAGE_SIZE = 200;

export async function renderSubscribers(container, { pageSize = PAGE_SIZE } = {}) {
    container.innerHTML = '<div class="loading">Carregando assinantes...</div>';
    
    const { data: subs, error, hasMore } = await listDocs('subscribers', { orderBy: ['created_at', 'desc'], limit: pageSize, paged: true });
      
    if (error) {
      container.innerHTML = unwrapSafeHTML(`<div class="error">Erro ao carregar: ${escapeHtml(error.message)}</div>`);
      return;
    }
    
    if (!subs || subs.length === 0) {
      container.innerHTML = '<p>Nenhum assinante encontrado.</p>';
      return;
    }

    // KPIs Logic
    let activeCount = subs.filter(s => s.active).length;
    let totalCount = subs.length;
    const last30Days = new Date();
    last30Days.setDate(last30Days.getDate() - 30);
    let newLast30 = subs.filter(s => new Date(s.created_at) > last30Days).length;
    let churnCount = subs.filter(s => !s.active && s.unsubscribed_at && new Date(s.unsubscribed_at) > last30Days).length;

    // Com a lista cortada, os indicadores vêm de contagens no servidor
    if (hasMore) {
      const since = last30Days.toISOString();
      const results = await Promise.all([
        countDocs('subscribers'),
        countDocs('subscribers', { where: [['active', '==', true]] }),
        countDocs('subscribers', { where: [['created_at', '>=', since]] }),
        countDocs('subscribers', { where: [['unsubscribed_at', '>=', since]] })
      ]);
      const failed = results.find(r => r.error);
      if (failed) {
        container.innerHTML = unwrapSafeHTML(`<div class="error">Erro ao contar assinantes: ${escapeHtml(failed.error.message)}</div>`);
        return;
      }
      [totalCount, activeCount, newLast30, churnCount] = results.map(r => r.data);
    }
    const churnRate = ((churnCount / (activeCount || 1)) * 100).toFixed(1);
    
    const rows = subs.map(s => `
      <tr style="border-bottom: 1px solid var(--border-subtle); transition: background-color var(--transition-fast);">
        <td style="padding: var(--space-md) 0; font-family: var(--font-ui);">${escapeHtml(s.email)}</td>
        <td style="padding: var(--space-md) 0; font-family: var(--font-ui); color: var(--text-muted); font-size: 0.85rem;">
          ${new Date(s.created_at).toLocaleDateString('pt-BR')}
        </td>
        <td style="padding: var(--space-md) 0;">
          <span style="padding: 0.2rem 0.6rem; border-radius: 2px; font-family: var(--font-ui); font-size: 0.75rem; border: 1px solid ${s.active ? 'var(--success)' : s.pending_confirmation ? 'var(--accent-subtle)' : 'var(--error)'}; color: ${s.active ? 'var(--success)' : s.pending_confirmation ? 'var(--accent-subtle)' : 'var(--error)'}; text-transform: uppercase; letter-spacing: 1px;">
            ${s.active ? 'Ativo' : s.pending_confirmation ? 'Pendente' : 'Inativo'}
          </span>
        </td>
        <td style="padding: var(--space-md) 0; font-family: var(--font-ui); font-size: 0.85rem; color: var(--text-muted);">
          ${s.unsubscribed_at ? new Date(s.unsubscribed_at).toLocaleDateString('pt-BR') : '-'}
        </td>
        <td style="padding: var(--space-md) 0; text-align: right;">
          <button class="toggle-subscriber-btn" data-id="${escapeHtml(s.id)}" data-active="${s.active ? 'true' : 'false'}" style="font-size: 0.75rem; padding: 0.2rem 0.5rem; background: transparent; border: 1px solid var(--border-strong); color: var(--text-primary); border-radius: 2px; cursor: pointer; transition: background var(--transition-fast);">
            ${s.active ? 'Inativar' : 'Ativar'}
          </button>
        </td>
      </tr>
    `).join('');
    
    container.innerHTML = unwrapSafeHTML(`
      <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: var(--space-md); margin-bottom: var(--space-xl);">
        <div class="kpi-card" style="background: var(--bg-elevated); padding: var(--space-lg); border-radius: 4px; border: 1px solid var(--border-subtle);">
          <div style="font-size: 0.75rem; color: var(--text-muted); text-transform: uppercase; letter-spacing: 1px;">Total de Assinantes</div>
          <div style="font-size: 2rem; font-family: var(--font-display);">${totalCount}</div>
          <div style="font-size: 0.8rem; color: var(--success);">${activeCount} ativos</div>
        </div>
        <div class="kpi-card" style="background: var(--bg-elevated); padding: var(--space-lg); border-radius: 4px; border: 1px solid var(--border-subtle);">
          <div style="font-size: 0.75rem; color: var(--text-muted); text-transform: uppercase; letter-spacing: 1px;">Novos (30 dias)</div>
          <div style="font-size: 2rem; font-family: var(--font-display);">+${newLast30}</div>
          <div style="font-size: 0.8rem; color: var(--text-muted);">Crescimento constante</div>
        </div>
        <div class="kpi-card" style="background: var(--bg-elevated); padding: var(--space-lg); border-radius: 4px; border: 1px solid var(--border-subtle);">
          <div style="font-size: 0.75rem; color: var(--text-muted); text-transform: uppercase; letter-spacing: 1px;">Taxa de Evasão (Churn)</div>
          <div style="font-size: 2rem; font-family: var(--font-display);">${churnRate}%</div>
          <div style="font-size: 0.8rem; color: var(--error);">${churnCount} saídas no mês</div>
        </div>
      </div>

      <div style="display: flex; justify-content: flex-end; gap: var(--space-sm); margin-bottom: var(--space-lg);">
        <button id="add-subscriber-btn" class="btn-primary" style="font-size: 0.8rem; padding: 0.4rem 0.8rem; background: var(--accent-subtle); color: var(--bg-primary); border: none; border-radius: 2px; cursor: pointer;">Cadastrar Manualmente</button>
        <button id="export-csv-btn" class="btn-secondary" style="font-size: 0.8rem; padding: 0.4rem 0.8rem; cursor: pointer;">Exportar CSV</button>
      </div>

      <table style="width: 100%; border-collapse: collapse; text-align: left;">
        <thead>
          <tr style="border-bottom: 1px solid var(--border-strong); color: var(--text-secondary); font-family: var(--font-ui); font-size: 0.8rem; text-transform: uppercase; letter-spacing: 1px;">
            <th style="padding-bottom: var(--space-sm); font-weight: 500;">E-mail</th>
            <th style="padding-bottom: var(--space-sm); font-weight: 500;">Inscrição</th>
            <th style="padding-bottom: var(--space-sm); font-weight: 500;">Status</th>
            <th style="padding-bottom: var(--space-sm); font-weight: 500;">Cancelamento</th>
            <th style="padding-bottom: var(--space-sm); font-weight: 500; text-align: right;">Ações</th>
          </tr>
        </thead>
        <tbody>
          ${rows}
        </tbody>
      </table>
      ${hasMore ? `
        <p id="subscribers-cut-notice" role="status" style="font-size: 0.8rem; color: var(--text-muted); font-family: var(--font-ui);">Mostrando os ${subs.length} assinantes mais recentes de ${totalCount}. A exportação CSV inclui todos.</p>
        <button type="button" id="load-more-subscribers-btn" class="btn-secondary" style="cursor: pointer;">Carregar mais</button>
      ` : ''}
    `);

    container.querySelector('#load-more-subscribers-btn')?.addEventListener('click', () => {
      renderSubscribers(container, { pageSize: pageSize + PAGE_SIZE });
    });

    container.querySelector('#export-csv-btn')?.addEventListener('click', async () => {
      let allSubs = subs;
      if (hasMore) {
        const res = await listDocs('subscribers', { orderBy: ['created_at', 'desc'] });
        if (res.error) {
          alert('Erro ao exportar: ' + res.error.message);
          return;
        }
        allSubs = res.data || [];
      }
      const csvText = buildSubscribersCsv(allSubs);
      const blob = new Blob(['\uFEFF' + csvText], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.setAttribute('href', url);
      link.setAttribute('download', `assinantes_${new Date().toISOString().split('T')[0]}.csv`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    });

    container.querySelector('#add-subscriber-btn')?.addEventListener('click', async () => {
      const typed = prompt("Digite o e-mail do assinante para cadastrar:");
      if (typed === null) return;
      // O e-mail normalizado é o ID do documento, como na inscrição pelo site
      const email = normalizeSubscriberEmail(typed);
      if (!/^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/.test(email)) {
        alert("E-mail inválido.");
        return;
      }
      const existing = subs.find(s => s.id === email || normalizeSubscriberEmail(s.email) === email);
      if (existing) {
        alert("Este e-mail já está cadastrado.");
        return;
      }
      // Fora da página carregada: conferir no servidor, pois gravar com o mesmo ID sobrescreveria
      if (hasMore) {
        const [byId, byEmail] = await Promise.all([
          getDocById('subscribers', email),
          listDocs('subscribers', { where: [['email', '==', email]] })
        ]);
        if (byId.error || byEmail.error) {
          alert("Não foi possível verificar se o e-mail já está cadastrado.");
          return;
        }
        if (byId.data || byEmail.data?.length) {
          alert("Este e-mail já está cadastrado.");
          return;
        }
      }
      
      const token = (typeof crypto !== 'undefined' && crypto.randomUUID)
        ? crypto.randomUUID()
        : (Math.random().toString(36).substring(2) + Date.now().toString(36));
      
      const payload = {
        id: email,
        email: email,
        active: true,
        unsubscribe_token: token,
        created_at: new Date().toISOString()
      };
      
      const { error } = await insertDocs('subscribers', payload);
      if (error) {
        alert("Erro ao cadastrar assinante: " + error.message);
      } else {
        renderSubscribers(container, { pageSize });
      }
    });

    container.querySelectorAll('.toggle-subscriber-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.id;
        const currentActive = btn.dataset.active === 'true';
        const newActive = !currentActive;
        
        btn.disabled = true;
        btn.innerText = 'Processando...';
        
        const payload = {
          active: newActive
        };
        
        if (!newActive) {
          payload.unsubscribed_at = new Date().toISOString();
        } else {
          payload.pending_confirmation = false;
          payload.confirmation_token = null;
          payload.unsubscribed_at = null; // Clear unsubscription date if reactivated
          payload.deactivated_reason = null;
          payload.deactivated_at = null;
        }
        
        const { error } = await updateDocById('subscribers', id, payload);
        if (error) {
          alert('Erro ao atualizar status: ' + error.message);
          btn.disabled = false;
          btn.innerText = currentActive ? 'Inativar' : 'Ativar';
        } else {
          renderSubscribers(container, { pageSize });
        }
      });
    });
}
