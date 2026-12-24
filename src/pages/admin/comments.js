import { listDocs, countDocs, updateDocById, deleteDocById } from './data.js';
import { escapeHtml, unwrapSafeHTML } from '../../utils/html.js';
import { attachPoemsToComments, formatCommentPoemHtml } from './comment-helpers.js';

const PAGE_SIZE = 100;

export async function renderComments(container, { pageSize = PAGE_SIZE } = {}) {
    container.innerHTML = '<div class="loading">Carregando comentários...</div>';
    
    try {
      const [commentsRes, poemsRes] = await Promise.all([
        listDocs('poem_comments', { orderBy: ['created_at', 'desc'], limit: pageSize, paged: true }),
        listDocs('poems')
      ]);
      
      if (commentsRes.error) {
        container.innerHTML = unwrapSafeHTML(`<div class="error">Erro ao carregar: ${escapeHtml(commentsRes.error.message)}</div>`);
        return;
      }
      
      const rawComments = commentsRes.data || [];
      const poems = poemsRes.data || [];
      
      if (rawComments.length === 0) {
        container.innerHTML = '<p>Nenhum comentário encontrado.</p>';
        return;
      }
      
      const comments = attachPoemsToComments(rawComments, poems);

      // Há mais comentários que os carregados: avisar, inclusive sobre pendentes fora da lista
      let cutNotice = '';
      if (commentsRes.hasMore) {
        const { data: pending } = await countDocs('poem_comments', { where: [['approved', '==', false]] });
        const hiddenPending = (pending || 0) - rawComments.filter(c => !c.approved).length;
        cutNotice = `Mostrando os ${rawComments.length} comentários mais recentes.` +
          (hiddenPending > 0 ? ` Há ${hiddenPending} pendente(s) mais antigo(s) fora da lista.` : '');
      }
      
      const rows = comments.map(c => `
        <tr style="border-bottom: 1px solid var(--border-subtle); transition: background-color var(--transition-fast);">
          <td style="padding: var(--space-md) 0; font-family: var(--font-ui); font-size: 0.85rem; color: var(--text-muted); width: 150px;">
            ${new Date(c.created_at).toLocaleDateString('pt-BR')}
          </td>
          <td style="padding: var(--space-md) 0;">
            <div style="font-family: var(--font-display); font-size: 1.1rem;">${escapeHtml(c.author_name)}</div>
            <div style="font-family: var(--font-ui); font-size: 0.85rem; color: var(--text-muted); margin-bottom: 0.5rem;">${formatCommentPoemHtml(c)}</div>
            <div style="font-family: var(--font-body); line-height: 1.4; color: var(--text-primary); max-width: 500px;">${escapeHtml(c.content)}</div>
          </td>
          <td style="padding: var(--space-md) 0; vertical-align: middle;">
            <span style="padding: 0.2rem 0.6rem; border-radius: 2px; font-family: var(--font-ui); font-size: 0.75rem; border: 1px solid ${c.approved ? 'var(--success)' : 'var(--accent-subtle)'}; color: ${c.approved ? 'var(--success)' : 'var(--accent-subtle)'}; text-transform: uppercase; letter-spacing: 1px;">
              ${c.approved ? 'Aprovado' : 'Pendente'}
            </span>
          </td>
          <td style="padding: var(--space-md) 0; text-align: right; vertical-align: middle;">
            ${!c.approved ? `<button class="approve-btn" data-id="${escapeHtml(c.id)}" style="color: var(--success); margin-right: 1rem;">Aprovar</button>` : ''}
            <button class="delete-comment-btn" data-id="${escapeHtml(c.id)}" style="color: var(--error);">Excluir</button>
          </td>
        </tr>
      `).join('');
      
      container.innerHTML = unwrapSafeHTML(`
        <table style="width: 100%; border-collapse: collapse; text-align: left;">
          <thead>
            <tr style="border-bottom: 1px solid var(--border-strong); color: var(--text-secondary); font-family: var(--font-ui); font-size: 0.8rem; text-transform: uppercase; letter-spacing: 1px;">
              <th style="padding-bottom: var(--space-sm); font-weight: 500;">Data</th>
              <th style="padding-bottom: var(--space-sm); font-weight: 500;">Autor e Comentário</th>
              <th style="padding-bottom: var(--space-sm); font-weight: 500;">Status</th>
              <th style="padding-bottom: var(--space-sm); text-align: right; font-weight: 500;">Ações</th>
            </tr>
          </thead>
          <tbody>
            ${rows}
          </tbody>
        </table>
        ${cutNotice ? `
          <p id="comments-cut-notice" role="status" style="font-size: 0.8rem; color: var(--text-muted); font-family: var(--font-ui);">${cutNotice}</p>
          <button type="button" id="load-more-comments-btn" class="btn-secondary" style="cursor: pointer;">Carregar mais</button>
        ` : ''}
      `);

      container.querySelector('#load-more-comments-btn')?.addEventListener('click', () => {
        renderComments(container, { pageSize: pageSize + PAGE_SIZE });
      });

      container.querySelectorAll('.approve-btn').forEach(btn => {
        btn.addEventListener('click', async () => {
          const id = btn.dataset.id;
          const { error } = await updateDocById('poem_comments', id, { approved: true });
          if (error) alert('Erro ao aprovar: ' + error.message);
          else renderComments(container, { pageSize });
        });
      });

      container.querySelectorAll('.delete-comment-btn').forEach(btn => {
        btn.addEventListener('click', async () => {
          if (!confirm('Excluir este comentário?')) return;
          const id = btn.dataset.id;
          const { error } = await deleteDocById('poem_comments', id);
          if (error) alert('Erro ao excluir: ' + error.message);
          else renderComments(container, { pageSize });
        });
      });
    } catch (err) {
      container.innerHTML = unwrapSafeHTML(`<div class="error">Erro ao carregar: ${escapeHtml(err.message)}</div>`);
    }
}
