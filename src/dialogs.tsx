import { type KeyboardEvent, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { normalizeName } from "./model.ts";

// Keep Tab inside the modal even when the browser normally skips buttons.
function trapTab(e: KeyboardEvent<HTMLDialogElement>) {
  if (e.key !== "Tab" || e.altKey || e.ctrlKey || e.metaKey) return;
  e.preventDefault();
  const controls = Array.from(
    e.currentTarget.querySelectorAll<HTMLElement>(
      "input:enabled, button:enabled",
    ),
  ).filter((el) => !el.hidden);
  const index = controls.findIndex((el) => el.matches(":focus"));
  controls[
    (index + (e.shiftKey ? -1 : 1) + controls.length) % controls.length
  ].focus();
}

export function NameEditor({
  ready,
  author,
  save,
}: {
  ready: boolean;
  author?: string;
  save: (name: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const edit = useRef<HTMLButtonElement>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const open = ready && (!author || editing);
  useLayoutEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (open) {
      el.showModal();
      input.current?.focus();
    } else if (el.open) {
      el.close();
      if (author) edit.current?.focus({ preventScroll: true });
      setEditing(false);
      setError("");
      // Only a first registration survives a brief page hide for the same owner.
      if (editing || author) setDraft("");
    }
  }, [open, author, editing]);
  return (
    <>
      <button
        type="button"
        ref={edit}
        id="edit-name"
        aria-haspopup="dialog"
        hidden={!author}
        disabled={!ready}
        onClick={() => {
          setDraft(author ?? "");
          setEditing(true);
        }}
      >
        名前変更
      </button>
      {createPortal(
        <dialog
          id="name-dialog"
          ref={dialog}
          aria-labelledby="profile-title"
          onKeyDown={trapTab}
          onCancel={(e) => {
            e.preventDefault();
            setEditing(false);
          }}
        >
          <form
            id="profile"
            aria-labelledby="profile-title"
            onSubmit={(e) => {
              e.preventDefault();
              if (!open) return;
              const name = normalizeName(draft);
              if (!name) {
                setError("表示名を確認してください");
                input.current?.focus();
                return;
              }
              try {
                save(name);
                setEditing(false);
              } catch {
                setError("このブラウザでサイトデータの保存を許可してください");
              }
            }}
          >
            <h2 id="profile-title">{author ? "名前変更" : "表示名の登録"}</h2>
            <label htmlFor="display">表示名（24文字まで）</label>
            <input
              id="display"
              ref={input}
              aria-describedby="name-error"
              maxLength={24}
              autoComplete="off"
              required
              pattern=".*\S.*"
              placeholder="例：あおい"
              value={open ? draft : ""}
              onChange={(e) => setDraft(e.currentTarget.value)}
            />
            <div id="name-error" role="alert">
              {error}
            </div>
            <div className="actions">
              <button
                id="cancel"
                type="button"
                hidden={!author}
                onClick={() => setEditing(false)}
              >
                キャンセル
              </button>
              <button id="save" type="submit">
                {author ? "保存" : "登録"}
              </button>
            </div>
          </form>
        </dialog>,
        document.body,
      )}
    </>
  );
}

export function RemoveButton({
  name,
  disabled,
  remove,
}: {
  name: string;
  disabled: boolean;
  remove: () => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const el = dialog.current;
    if (!open || !el) return;
    el.showModal();
    keep.current?.focus();
    return () => {
      el.close();
      trigger.current?.focus({ preventScroll: true });
    };
  }, [open]);
  function cancel() {
    setOpen(false);
  }
  return (
    <>
      <button
        type="button"
        ref={trigger}
        className="remove"
        aria-label="削除"
        aria-haspopup="dialog"
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          stroke="currentColor"
          strokeWidth="1.7"
          fill="none"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M3 6h18M9 6V3h6v3M5 6l1 14a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1l1-14M10 10v7m4-7v7" />
        </svg>
      </button>
      {open &&
        createPortal(
          <dialog
            id="delete-dialog"
            ref={dialog}
            aria-labelledby="delete-title"
            onKeyDown={trapTab}
            onCancel={(e) => {
              e.preventDefault();
              cancel();
            }}
          >
            <h2 id="delete-title">
              『<bdi id="delete-item">{name}</bdi>』を削除しますか？
            </h2>
            <div className="actions">
              <button type="button" id="keep" ref={keep} onClick={cancel}>
                キャンセル
              </button>
              <button
                type="button"
                id="confirm-delete"
                onClick={() => {
                  cancel();
                  remove();
                }}
              >
                削除
              </button>
            </div>
          </dialog>,
          document.body,
        )}
    </>
  );
}
