/* global document */

// Only the current dialog may consume a history or replay response. A reply
// can already be queued in the frame when the player closes and reopens it.
export class HistoryDialog {
  constructor(battle) {
    this.battle = battle;
    this.sequence = 0;
  }
  setCurrent(id) {
    this.currentID = id;
    if (this.proof) this.proof.hidden = !id;
  }
  open() {
    const dialog = document.getElementById('arena-dialog');
    document.getElementById('dialog-title').textContent = '对局记录';
    document.getElementById('dialog-description').textContent = '查看对局结果及当时可见的回放。';
    document.getElementById('decision-dialog-timer').hidden = true;
    this.list = document.createElement('div');
    this.list.className = 'platform-ledger';
    this.list.tabIndex = -1;
    document.getElementById('dialog-cards').replaceChildren(this.list);
    this.actions = document.getElementById('dialog-actions');
    this.status = document.createElement('p');
    this.status.className = 'platform-history-status';
    this.status.setAttribute('role', 'status');
    this.close = this.battle.button('关闭', () => this.battle.closeInfo());
    this.close.className = 'secondary-button';
    this.retry = this.button('重试', (button) => this.read({ type: 'history' }, button));
    this.retry.hidden = true;
    this.actions.replaceChildren(this.status, this.retry, this.close);
    if (!dialog.open) dialog.showModal();
    this.read({ type: 'history' }, this.retry);
  }
  button(label, action) {
    const button = this.battle.button(label, () => {
      if (!this.pending && this.list && button.isConnected) action(button);
    });
    button.onkeydown = (event) => {
      if (event.key === 'Enter' && event.repeat) event.preventDefault();
    };
    return button;
  }
  cancel() {
    if (this.pending) this.battle.host.send({ type: 'cancel-read' });
    this.pending = null;
    this.list = null;
    this.proof = null;
    this.retry = null;
    this.close = null;
    this.status = null;
  }
  read(message, button) {
    const requestID = ++this.sequence;
    this.pending = { requestID, button };
    // Leave the active button focusable and keep Close available.
    for (const control of this.controls()) control.setAttribute('aria-disabled', 'true');
    button.setAttribute('aria-busy', 'true');
    const row = button.closest('.platform-history-row');
    if (row) row.append(this.status);
    else this.actions.prepend(this.status);
    this.status.textContent = row ? '正在读取回放…' : '正在读取对局记录…';
    this.battle.host.send({ ...message, requestID });
  }
  controls() {
    return Array.from(document.querySelectorAll('#arena-dialog button')).filter(
      (item) => item !== this.close,
    );
  }
  receive(message) {
    if (!this.pending || this.pending.requestID !== message.requestID) return;
    const { button } = this.pending;
    this.pending = null;
    if (!document.getElementById('arena-dialog').open) return;
    if (message.type === 'replay') {
      this.cancel();
      this.battle.replay(message.replay);
      return;
    }
    button.removeAttribute('aria-busy');
    for (const control of this.controls()) control.removeAttribute('aria-disabled');
    if (message.type === 'read-error') {
      if (button === this.retry) this.retry.hidden = false;
      this.status.textContent = message.message;
      return;
    }
    const focus = document.activeElement;
    const moveFocus = focus === button || focus === this.list;
    this.status.textContent = '';
    this.render(message.page);
    if (moveFocus) (this.list.firstElementChild ?? this.list).focus({ preventScroll: true });
    else if (focus === this.close) this.close.focus({ preventScroll: true });
    document.getElementById('arena-dialog').scrollTop = 0;
  }
  render(page) {
    this.list.replaceChildren();
    for (const result of page.items) {
      const row = document.createElement('section');
      row.className = 'platform-history-row';
      row.tabIndex = -1;
      const text = document.createElement('span');
      text.className = 'platform-history-summary';
      const outcome = document.createElement('strong');
      outcome.textContent = {
        win: '胜利',
        loss: '失败',
        draw: '平局',
        system_cancelled: '系统取消',
      }[result.outcome];
      const score = document.createElement('span');
      score.textContent = `${result.scores[result.you]} : ${result.scores[1 - result.you]}`;
      const date = new Date(result.terminalAt * 1000);
      const time = document.createElement('time');
      if (Number.isFinite(date.getTime())) time.dateTime = date.toISOString();
      time.textContent = date.toLocaleString().replace(/\s+(am|pm)$/i, '\u00a0$1');
      text.append(outcome, score, time);
      const controls = document.createElement('div');
      controls.className = 'platform-history-actions';
      controls.append(
        this.button('回放', (button) => this.read({ type: 'replay', id: result.id }, button)),
        this.button('随机验证', () =>
          this.battle.host.send({ type: 'proof', id: result.id, terminal: true }),
        ),
      );
      for (const action of controls.children) action.className = 'secondary-button';
      row.append(text, controls);
      this.list.append(row);
    }
    if (!page.items.length) this.list.textContent = '暂无对局记录。';
    this.proof = this.button('验证当前对局随机性', () => {
      if (this.currentID)
        this.battle.host.send({ type: 'proof', id: this.currentID, terminal: false });
    });
    this.proof.className = 'secondary-button';
    this.proof.hidden = !this.currentID;
    this.actions.replaceChildren(this.status, this.proof);
    this.list.scrollTop = 0;
    if (page.nextCursor)
      this.actions.append(
        this.button('下一页', (button) =>
          this.read({ type: 'history', cursor: page.nextCursor }, button),
        ),
      );
    this.actions.append(this.close);
  }
}
