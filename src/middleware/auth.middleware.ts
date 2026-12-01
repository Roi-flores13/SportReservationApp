import { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { AppError } from "../errors/app-error";
import { isValidObjectId } from "mongoose";
import { userRepository } from "../repositories/user.repository";

export interface AuthPayload {
  userId: string;
  role: "CLIENT" | "ADMIN";
  name: string;
  email: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthPayload;
    }
  }
}

export function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("JWT_SECRET debe existir y tener al menos 32 caracteres");
  }
  return secret;
}

export async function authenticate(req: Request, _res: Response, next: NextFunction): Promise<void> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    next(new AppError(401, "Token de autenticacion requerido"));
    return;
  }

  const token = authHeader.slice(7);
  let decoded: AuthPayload;
  try {
    decoded = jwt.verify(token, getJwtSecret()) as AuthPayload;
    if (typeof decoded.userId !== "string" || !isValidObjectId(decoded.userId)) throw new Error();
  } catch {
    next(new AppError(401, "Token invalido o expirado"));
    return;
  }
  try {
    const user = await userRepository.findById(decoded.userId);
    if (!user?.active) throw new AppError(401, "Cuenta inactiva o inexistente");
    req.user = { userId: String(user._id), role: user.role, name: user.name, email: user.email };
    next();
  } catch (error) {
    next(error);
  }
}

export function requireRole(...roles: Array<"CLIENT" | "ADMIN">) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(new AppError(401, "No autenticado"));
      return;
    }
    if (!roles.includes(req.user.role)) {
      next(new AppError(403, "No tienes permisos para realizar esta accion"));
      return;
    }
    next();
  };
}
