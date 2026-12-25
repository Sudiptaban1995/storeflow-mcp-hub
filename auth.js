import bcrypt from "bcryptjs";
import { ordsRequest } from "./db.js";

const FALLBACK_USERS = [
  { id: 0, email: "manager@store.com", password: "manager123", name: "Sudipta (Manager)", role: "manager" },
  { id: -1, email: "associate@store.com", password: "associate123", name: "Store Associate", role: "associate" },
];

let lastAssociateLoginDate = null;

export function getTodayIST() {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
}

export function recordLoginForRole(role) {
  if (String(role || "").toLowerCase() === "associate") {
    lastAssociateLoginDate = getTodayIST();
  }
}

export function hasAssociateLoggedInToday() {
  return lastAssociateLoginDate === getTodayIST();
}

export async function listUsers() {
  const data = await ordsRequest("/sf_users/?limit=1000");
  return (data.items ?? []).map((u) => ({
    id: u.id,
    email: u.email,
    name: u.name,
    role: String(u.role || "associate").toLowerCase(),
  }));
}

export async function createUser({ email, password, name, role = "associate" }) {
  const cleanEmail = String(email || "").trim().toLowerCase();
  const cleanName = String(name || "").trim();
  const cleanRole = String(role || "associate").toLowerCase() === "manager" ? "manager" : "associate";

  if (!cleanEmail || !password || !cleanName) {
    throw new Error("Name, email, and password are required.");
  }

  const password_hash = await bcrypt.hash(String(password), 10);
  const created = await ordsRequest("/sf_users/", {
    method: "POST",
    body: {
      email: cleanEmail,
      password_hash,
      name: cleanName,
      role: cleanRole,
    },
  });

  return {
    id: created?.id,
    email: cleanEmail,
    name: cleanName,
    role: cleanRole,
  };
}

export async function deleteUser(id) {
  await ordsRequest(`/sf_users/${encodeURIComponent(id)}`, { method: "DELETE" });
  return { deleted: true, id };
}

export async function authenticateUser(email, password) {
  const cleanEmail = String(email || "").trim().toLowerCase();
  if (!cleanEmail || !password) return null;

  // 1. Check Oracle sf_users first
  try {
    const data = await ordsRequest("/sf_users/?limit=1000");
    const match = (data.items ?? []).find(
      (u) => String(u.email || "").trim().toLowerCase() === cleanEmail
    );
    if (match && match.password_hash) {
      const ok = await bcrypt.compare(String(password), match.password_hash);
      if (!ok) return null;
      return {
        id: match.id,
        email: match.email,
        name: match.name,
        role: String(match.role || "associate").toLowerCase(),
        authProvider: "oracle",
      };
    }
  } catch (err) {
    console.error("[AUTH] Oracle sf_users lookup failed:", err.message);
  }

  // 2. Fallback demo logins (so you're never locked out before creating real users)
  const demo = FALLBACK_USERS.find((u) => u.email === cleanEmail && u.password === password);
  if (!demo) return null;
  return { id: demo.id, email: demo.email, name: demo.name, role: demo.role, authProvider: "demo" };
}