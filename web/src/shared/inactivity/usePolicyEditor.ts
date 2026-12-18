import { useRef, useState, useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  captureStationSession,
  stationSessionMatches,
  StationSessionChangedError,
  isStationSessionChanged,
  clearStationSession,
} from '@shared/charityManagement';
import { isApiError, isUnauthorized, isForbidden } from '@shared/query/http';
import { operationKey, responseOutcomeUnknown } from '@shared/operations/api';
import type { PageSize } from '@shared/operations/pageNumbers';
import { putPolicy, previewPolicy, type Policy, type Configuration, type Preview } from './api';
import { editPolicy, readDraft, matchesPolicy, type PolicyDraft } from './policyDraft';

export const policyKey = ['admin', 'inactivity-policy'] as const;
export function accessLost(error: unknown) {
  return isUnauthorized(error) || isForbidden(error) || isStationSessionChanged(error);
}

interface SaveRequest {
  revision: string;
  policy: Policy;
  key: string;
}
export interface PreviewState {
  page: string;
  size: PageSize;
  revision: string;
  result?: Preview;
  failed?: boolean;
}
type Work = 'preview' | 'save' | 'reload';
interface Edit {
  base: Configuration;
  draft: PolicyDraft;
}

export function usePolicyEditor(
  current: Configuration,
  refresh: () => Promise<Configuration>,
  zh: boolean,
) {
  const client = useQueryClient();
  const [edit, setEdit] = useState<Edit>();
  const [retry, setRetry] = useState<SaveRequest>();
  const [checked, setChecked] = useState(false);
  const [preview, setPreview] = useState<PreviewState>();
  const [size, setSize] = useState<PageSize>(20);
  const [pending, setPending] = useState<Work>();
  const [message, setMessage] = useState('');
  const [saved, setSaved] = useState<string>();
  const [error, setError] = useState('');
  const [denied, setDenied] = useState<unknown>();
  const busy = useRef(false);
  const form = useRef<HTMLFormElement>(null);
  const active = useRef(true);
  const leave = () => {
    active.current = false;
  };
  useEffect(() => {
    active.current = true;
    return leave;
  }, []);
  const base = edit?.base ?? current;
  const draft = edit?.draft ?? editPolicy(current);
  const parsed = readDraft(draft, base);
  const sameRequest = !!retry && !parsed.invalid && matchesPolicy(parsed.value, retry.policy);
  const changed = base.revision !== current.revision;
  const dirty = !!edit || !!retry || pending === 'save';
  const change = (next: PolicyDraft, source = base) => {
    const clean = JSON.stringify(next) === JSON.stringify(editPolicy(source));
    setEdit(clean && !retry ? undefined : { base: source, draft: next });
    setMessage('');
    setSaved(undefined);
    setError('');
    setPreview(undefined);
  };
  const replace = (next: PolicyDraft) => {
    change(next, current);
    setRetry(undefined);
    setChecked(false);
    setMessage(zh ? '已更新草稿，尚未保存。' : 'Draft updated. Review it before saving.');
  };
  const discard = () => {
    setEdit(undefined);
    setRetry(undefined);
    setChecked(false);
    setMessage(zh ? '已采用站点当前设置。' : 'Using the current saved settings.');
    setError('');
    setSaved(undefined);
    setPreview(undefined);
  };
  const validate = () => {
    if (!form.current?.reportValidity()) return false;
    if (parsed.invalid) {
      form.current.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      setError(zh ? '请先改正标出的天数或积分数额。' : 'Check the highlighted days or amounts.');
      return false;
    }
    if (parsed.noAction) {
      setError(
        zh
          ? '请至少启用积分衰减或保护性封禁中的一项，再启用政策。'
          : 'Enable credit decay or protective bans before enabling the policy.',
      );
      return false;
    }
    if (parsed.noAmount) {
      setError(
        zh
          ? '请为至少一种积分填写大于零的扣减数量。'
          : 'Enter a positive decay amount for at least one currency.',
      );
      return false;
    }
    return true;
  };
  const run = async (work: Work, action: (check: () => void) => Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    setPending(work);
    setError('');
    setMessage('');
    setSaved(undefined);
    try {
      const account = captureStationSession(client, 'admin');
      await action(() => {
        if (!active.current || !stationSessionMatches(client, 'admin', account))
          throw new StationSessionChangedError();
      });
    } catch (failure) {
      if (accessLost(failure)) {
        if (isUnauthorized(failure)) clearStationSession(client, 'admin');
        setDenied(failure);
      } else
        setError(
          zh
            ? '操作未完成。请重新读取后再试，草稿已保留。'
            : 'Could not complete the action. Reload and try again. Your draft is intact.',
        );
    } finally {
      setPending(undefined);
      busy.current = false;
    }
  };
  const refreshAudit = () =>
    void client.invalidateQueries({ queryKey: ['admin', 'inactivity-policy-history', 'audits'] });

  // Checking never submits a save, even if the old revision is still current.
  const checkSaved = async (check: () => void, request?: SaveRequest) => {
    let latest: Configuration;
    try {
      latest = await refresh();
    } catch (failure) {
      check();
      if (accessLost(failure)) throw failure;
      setChecked(false);
      setError(
        request
          ? zh
            ? '未能核对上次保存。这次没有重新提交，请再检查一次。'
            : 'Could not check the last save. Nothing was resubmitted. Check again.'
          : zh
            ? '重新读取失败，草稿已保留。'
            : 'Reload failed. Your draft is intact.',
      );
      return;
    }
    check();
    if (latest.revision === base.revision) {
      setChecked(!!request);
      setMessage(
        request
          ? zh
            ? '站点仍是原版本。可以重试原保存，也可以继续修改草稿。'
            : 'The saved version is unchanged. Retry the original save or keep editing.'
          : zh
            ? '站点设置未变，已保留当前输入。'
            : 'Saved settings are unchanged. Your entries are intact.',
      );
      return latest;
    }
    setChecked(false);
    setRetry(undefined);
    const matches = request && matchesPolicy(latest, request.policy);
    if (!parsed.invalid && matchesPolicy(latest, parsed.value)) setEdit(undefined);
    if (matches) refreshAudit();
    setMessage(
      matches
        ? zh
          ? '当前设置已与上次提交一致，没有重新提交。'
          : 'The saved settings already match your last request. Nothing was resubmitted.'
        : request
          ? zh
            ? '站点政策已更新。没有重交旧请求，请核对差异。'
            : 'The saved policy changed. The earlier request was not resubmitted. Review the settings.'
          : zh
            ? '已读取站点最新政策。'
            : 'Loaded the current saved policy.',
    );
    return latest;
  };
  const reload = () =>
    run('reload', async (check) => {
      await checkSaved(check, retry);
    });
  const save = () => {
    if (changed || busy.current || (!sameRequest && retry && !checked) || !validate()) return;
    return run('save', async (check) => {
      if (retry) {
        const latest = await checkSaved(check, retry);
        if (!latest || latest.revision !== retry.revision) return;
        setMessage('');
      }
      const request: SaveRequest =
        retry && sameRequest
          ? retry
          : {
              policy: parsed.value,
              revision: base.revision,
              key: operationKey(),
            };
      await client.cancelQueries({ queryKey: policyKey });
      check();
      let updated: Configuration;
      try {
        updated = await putPolicy(request.revision, request.policy, request.key);
      } catch (failure) {
        check();
        if (accessLost(failure)) throw failure;
        const conflict = isApiError(failure) && failure.status === 409;
        if (conflict || !isApiError(failure) || responseOutcomeUnknown(failure)) {
          setRetry(request);
          setChecked(false);
          setEdit({ base, draft });
          setPreview(undefined);
          if (conflict) {
            await checkSaved(check, request);
          } else
            setError(
              zh
                ? '未收到可靠的保存结果。可以只检查，也可以先核对再重试原保存。'
                : 'Save not confirmed. Check without writing or retry the original save after a check.',
            );
        } else {
          setRetry(undefined);
          setError(
            zh
              ? '保存未成功。请检查天数、金额和站点时区。'
              : 'Save failed. Check the days, amounts and site time zone.',
          );
        }
        return;
      }
      check();
      setRetry(undefined);
      setChecked(false);
      setPreview(undefined);
      setEdit(undefined);
      const cached = client.setQueryData<Configuration>(policyKey, (previous) =>
        previous && BigInt(previous.revision) > BigInt(updated.revision) ? previous : updated,
      );
      refreshAudit();
      if (retry && sameRequest) {
        // An idempotent replay confirms the earlier write, not the newest version.
        try {
          const latest = await refresh();
          check();
          if (latest.revision !== updated.revision) {
            setMessage(
              zh
                ? '上次保存已确认，之后政策又有更新。现在显示最新内容。'
                : 'The earlier save was confirmed. A newer policy is shown.',
            );
            return;
          }
        } catch (failure) {
          check();
          if (accessLost(failure)) throw failure;
          setError(
            zh
              ? '上次保存已确认。暂时无法核对最新政策，请重新读取。'
              : 'The earlier save was confirmed. Reload to check the current policy.',
          );
          return;
        }
      }
      if (cached?.revision === updated.revision) setSaved(updated.revision);
      else
        setMessage(
          zh ? '保存已确认。现在显示后来更新的政策。' : 'Save confirmed. A newer policy is shown.',
        );
    });
  };
  const loadPreview = (page = '1', nextSize = size) => {
    if (changed || busy.current || retry || !validate()) return;
    const next = { page, size: nextSize, revision: base.revision };
    setPreview(next);
    return run('preview', async (check) => {
      try {
        const result = await previewPolicy(base.revision, parsed.value, page, nextSize);
        check();
        setPreview({ ...next, result });
        setSize(nextSize);
        refreshAudit();
      } catch (failure) {
        check();
        if (accessLost(failure)) throw failure;
        setPreview({ ...next, failed: true });
        if (isApiError(failure) && failure.status === 409) await checkSaved(check);
      }
    });
  };
  return {
    form,
    leave,
    base,
    draft,
    parsed,
    change,
    replace,
    discard,
    dirty,
    changed,
    denied,
    retry,
    sameRequest,
    checked,
    pending,
    save,
    reload,
    loadPreview,
    preview,
    saved: saved === current.revision,
    error,
    message,
  };
}
