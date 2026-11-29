import { useState } from "react";
import { createPortalUser, getPortalUsers, setPortalPassword, setPortalUserActive, signOutPortalUserEverywhere, type PortalRole, type PortalUserRow, friendlyError } from "../api";
import { useToken } from "../auth";
import { Chip } from "../components/Chip";
import { useToast } from "../components/Toast";
import { dayAndTime } from "../lib/time";
import { usePolled } from "../lib/usePolled";

/** A strong password to read out or send: 14 characters, no look-alikes (0/O, 1/l). */
export function generatePassword(random: (n: number) => number = (n) => crypto.getRandomValues(new Uint32Array(1))[0]! % n): string {
  const chars = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "";
  for (let i = 0; i < 14; i++) out += chars[random(chars.length)];
  return out;
}

const ROLE_WORDS: Record<PortalRole, string> = { FINANCE: "Finance (records money)", INVESTOR: "Investor (read-only)" };

function PasswordField({ value, onChange, id }: { value: string; onChange: (v: string) => void; id: string }) {
  return (
    <div className="row-buttons">
      <input id={id} type="text" autoComplete="new-password" minLength={10} value={value} onChange={(e) => onChange(e.target.value)} placeholder="At least 10 characters" />
      <button type="button" className="tonal-button" onClick={() => onChange(generatePassword())}>
        Make one
      </button>
    </div>
  );
}

function UserRow({ user, onChanged }: { user: PortalUserRow; onChanged: () => void }) {
  const token = useToken();
  const toast = useToast();
  const [resetting, setResetting] = useState(false);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(work: () => Promise<unknown>, done: string) {
    setBusy(true);
    setError(null);
    try {
      await work();
      toast(done);
      setResetting(false);
      setPassword("");
      onChanged();
    } catch (err) {
      setError(friendlyError(err, "That didn't work. Please try again."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="portal-user">
      <div>
        <strong>{user.name}</strong> · {user.phone} · {ROLE_WORDS[user.role]} {user.active ? <Chip tone="green">Active</Chip> : <Chip tone="red">Turned off</Chip>}
        <div className="muted small">
          Password set {dayAndTime(user.passwordSetAt)} · {user.lastSignInAt ? `last signed in ${dayAndTime(user.lastSignInAt)}` : "never signed in"} ·{" "}
          {user.activeSessions === 0 ? "not signed in anywhere" : `signed in on ${user.activeSessions} ${user.activeSessions === 1 ? "browser" : "browsers"}`}
        </div>
      </div>
      {resetting ? (
        <form
          className="stack-tight"
          onSubmit={(e) => {
            e.preventDefault();
            void run(() => setPortalPassword(token, user.id, password), `New password set for ${user.name}. Their other sessions have ended.`);
          }}
        >
          <label htmlFor={`pw-${user.id}`} className="small">
            New password (tell {user.name} yourself; it isn&apos;t sent anywhere)
          </label>
          <PasswordField id={`pw-${user.id}`} value={password} onChange={setPassword} />
          <div className="row-buttons">
            <button type="submit" className="primary-button" disabled={busy || password.length < 10}>
              Set password
            </button>
            <button type="button" className="tonal-button" onClick={() => setResetting(false)}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <div className="row-buttons">
          <button type="button" className="tonal-button" disabled={busy} onClick={() => setResetting(true)}>
            Set a new password
          </button>
          <button
            type="button"
            className="tonal-button"
            disabled={busy || user.activeSessions === 0}
            title="Ends every session they have now. They can sign in again with their password."
            onClick={() => void run(() => signOutPortalUserEverywhere(token, user.id), `${user.name} is signed out everywhere.`)}
          >
            Sign out everywhere
          </button>
          {user.active ? (
            <button type="button" className="danger-button" disabled={busy} onClick={() => void run(() => setPortalUserActive(token, user.id, false), `${user.name} can no longer sign in.`)}>
              Turn off
            </button>
          ) : (
            <button type="button" className="tonal-button" disabled={busy} onClick={() => void run(() => setPortalUserActive(token, user.id, true), `${user.name} can sign in again.`)}>
              Turn on
            </button>
          )}
        </div>
      )}
      {error ? <p className="error-text small">{error}</p> : null}
    </li>
  );
}

/**
 * Settings → Portal users: the finance person and the investor. Only an
 * admin creates them, sets or resets their passwords and turns them off;
 * there is no sign-up and no self-reset. They sign in at the same site with
 * their phone number and password, and see only their own pages.
 */
export function PortalUsersCard() {
  const token = useToken();
  const toast = useToast();
  const users = usePolled(() => getPortalUsers(token), "portal-users", undefined, "Loading portal users");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [role, setRole] = useState<PortalRole>("FINANCE");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await createPortalUser(token, { name, phone, role, password });
      toast(`${name} can now sign in with their phone number and the password you set.`);
      setName("");
      setPhone("");
      setPassword("");
      users.refresh();
    } catch (err) {
      setError(friendlyError(err, "We couldn't add them. Please try again."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      {users.error ? <p className="error-text">{users.error}</p> : null}
      <ul className="portal-users">
        {(users.data?.users ?? []).map((u) => (
          <UserRow key={u.id} user={u} onChanged={users.refresh} />
        ))}
        {users.data && users.data.users.length === 0 ? <li className="muted">No portal users yet.</li> : null}
      </ul>
      <form className="stack-tight" onSubmit={add}>
        <h3>Add a portal user</h3>
        <div className="fin-form-grid">
          <label className="field">
            <span>Name</span>
            <input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} required />
          </label>
          <label className="field">
            <span>Phone number</span>
            <input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="0XXXXXXXXX" required />
          </label>
          <label className="field">
            <span>Role</span>
            <select value={role} onChange={(e) => setRole(e.target.value as PortalRole)}>
              <option value="FINANCE">{ROLE_WORDS.FINANCE}</option>
              <option value="INVESTOR">{ROLE_WORDS.INVESTOR}</option>
            </select>
          </label>
        </div>
        <label htmlFor="new-portal-password" className="small">
          Password (tell them yourself; it isn&apos;t sent anywhere)
        </label>
        <PasswordField id="new-portal-password" value={password} onChange={setPassword} />
        <div className="row-buttons">
          <button type="submit" className="primary-button" disabled={busy || password.length < 10}>
            Add
          </button>
        </div>
        {error ? <p className="error-text">{error}</p> : null}
      </form>
    </div>
  );
}
