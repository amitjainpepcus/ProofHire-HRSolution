"""
auth.py - Supabase JWT verification + RBAC authorization dependencies for ProofHire.

Verifies Bearer JWT access tokens issued by Supabase Auth using Supabase's
public JWKS endpoint (<SUPABASE_URL>/auth/v1/.well-known/jwks.json):
  - Cryptographic signature verification via PyJWKClient + PyJWT
  - Expiration (`exp`), issuer (`iss`), audience (`aud`), and subject (`sub`) checks
  - SQLite user synchronization (role, active status, effective permissions)
  - Fail-closed: missing/invalid/expired tokens -> HTTP 401;
    deactivated user or missing permission -> HTTP 403
"""

from __future__ import annotations

import os
import threading
from dataclasses import dataclass
from typing import Any, Callable, Dict, FrozenSet, Optional

import jwt
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jwt import PyJWKClient

from database import sync_authenticated_user
from permissions import resolve_permissions

ALLOWED_JWKS_ALGORITHMS = ["ES256", "ES384", "RS256", "RS384", "EdDSA"]

_bearer_scheme = HTTPBearer(auto_error=False)
_jwks_lock = threading.Lock()
_jwks_clients: Dict[str, PyJWKClient] = {}


@dataclass(frozen=True)
class AuthenticatedUser:
    user_id: str
    app_user_id: int
    email: Optional[str]
    full_name: str
    role: str
    is_active: bool
    permissions: FrozenSet[str]
    created_at: Optional[str]
    last_login_at: Optional[str]
    claims: Dict[str, Any]
    role_id: Optional[int] = None
    role_name: Optional[str] = None

    def has_permission(self, permission: str) -> bool:
        return permission in self.permissions

    def has_any_permission(self, *permissions: str) -> bool:
        return any(p in self.permissions for p in permissions)


def get_supabase_auth_config() -> Dict[str, str]:
    supabase_url = (os.environ.get("SUPABASE_URL") or "").strip().rstrip("/")
    jwks_url = (os.environ.get("SUPABASE_JWKS_URL") or "").strip()
    issuer = (os.environ.get("SUPABASE_JWT_ISSUER") or "").strip()
    audience = (os.environ.get("SUPABASE_JWT_AUDIENCE") or "authenticated").strip()

    if supabase_url:
        if not jwks_url:
            jwks_url = f"{supabase_url}/auth/v1/.well-known/jwks.json"
        if not issuer:
            issuer = f"{supabase_url}/auth/v1"

    return {
        "supabase_url": supabase_url,
        "jwks_url": jwks_url,
        "issuer": issuer,
        "audience": audience,
    }


def is_auth_configured() -> bool:
    cfg = get_supabase_auth_config()
    return bool(cfg["jwks_url"] and cfg["issuer"])


def _get_jwk_client(jwks_url: str) -> PyJWKClient:
    with _jwks_lock:
        client = _jwks_clients.get(jwks_url)
        if client is None:
            client = PyJWKClient(jwks_url, cache_jwk_set=True, lifespan=300, timeout=10)
            _jwks_clients[jwks_url] = client
        return client


def _unauthorized(detail: str) -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail=detail,
        headers={"WWW-Authenticate": "Bearer"},
    )


def verify_supabase_jwt(token: str) -> Dict[str, Any]:
    """
    Verify a Supabase access token against the configured JWKS endpoint.
    Never decodes without signature verification.
    Returns verified claims dict.
    """
    if not token or not token.strip():
        raise _unauthorized("Missing authentication token.")

    cfg = get_supabase_auth_config()
    jwks_url = cfg["jwks_url"]
    issuer = cfg["issuer"]
    audience = cfg["audience"]

    if not jwks_url or not issuer:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Backend Supabase authentication is not configured. Set SUPABASE_URL in backend/.env.",
        )

    try:
        header = jwt.get_unverified_header(token)
    except jwt.PyJWTError as exc:
        raise _unauthorized("Invalid authentication token header.") from exc

    alg = header.get("alg")
    if alg not in ALLOWED_JWKS_ALGORITHMS:
        raise _unauthorized("Unsupported token signing algorithm.")

    try:
        jwk_client = _get_jwk_client(jwks_url)
        signing_key = jwk_client.get_signing_key_from_jwt(token)
        claims = jwt.decode(
            token,
            signing_key.key,
            algorithms=ALLOWED_JWKS_ALGORITHMS,
            issuer=issuer,
            audience=audience,
            leeway=5,
            options={
                "require": ["exp", "sub", "iss"],
                "verify_signature": True,
                "verify_exp": True,
                "verify_nbf": True,
                "verify_iss": True,
                "verify_aud": bool(audience),
            },
        )
    except jwt.ExpiredSignatureError as exc:
        raise _unauthorized("Session expired. Please sign in again.") from exc
    except jwt.InvalidIssuerError as exc:
        raise _unauthorized("Invalid token issuer.") from exc
    except jwt.InvalidAudienceError as exc:
        raise _unauthorized("Invalid token audience.") from exc
    except (jwt.PyJWKClientError, jwt.PyJWTError) as exc:
        raise _unauthorized("Invalid authentication token.") from exc

    user_id = claims.get("sub")
    if not isinstance(user_id, str) or not user_id.strip():
        raise _unauthorized("Token missing valid subject claim.")

    return claims


def get_current_user(
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(_bearer_scheme),
) -> AuthenticatedUser:
    """FastAPI dependency: verify Supabase Bearer JWT and load RBAC role/permissions from SQLite."""
    if credentials is None or credentials.scheme.lower() != "bearer" or not credentials.credentials:
        raise _unauthorized("Authentication required. Provide a valid Bearer token.")

    claims = verify_supabase_jwt(credentials.credentials)
    sub = claims["sub"].strip()
    email = claims.get("email")
    user_meta = claims.get("user_metadata") if isinstance(claims.get("user_metadata"), dict) else {}
    full_name = (user_meta.get("full_name") or user_meta.get("name") or "").strip()

    app_user = sync_authenticated_user(
        supabase_user_id=sub,
        email=email,
        full_name=full_name,
    )

    if not app_user.get("is_active", True):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Your account has been deactivated. Contact a Super Admin.",
        )

    role = app_user["role"]
    if isinstance(app_user.get("permissions"), (list, tuple, set, frozenset)):
        effective_permissions = frozenset(app_user["permissions"])
    else:
        effective_permissions = resolve_permissions(role, app_user.get("custom_permissions"))

    return AuthenticatedUser(
        user_id=sub,
        app_user_id=app_user["id"],
        email=app_user.get("email") or email,
        full_name=app_user.get("full_name") or full_name or (email or "User"),
        role=role,
        is_active=True,
        permissions=effective_permissions,
        created_at=app_user.get("created_at"),
        last_login_at=app_user.get("last_login_at"),
        claims=claims,
        role_id=app_user.get("role_id"),
        role_name=app_user.get("role_name") or role,
    )


def require_permission(*required_permissions: str) -> Callable[[AuthenticatedUser], AuthenticatedUser]:
    """Dependency factory enforcing that the authenticated user holds at least one listed permission."""

    def _dependency(current_user: AuthenticatedUser = Depends(get_current_user)) -> AuthenticatedUser:
        if not current_user.has_any_permission(*required_permissions):
            try:
                import audit_timeline_service

                audit_timeline_service.append_audit_log(
                    action="unauthorized_access_blocked",
                    category="Security",
                    entity_type="endpoint",
                    entity_id=",".join(required_permissions),
                    actor_user_id=current_user.user_id,
                    actor_name=current_user.full_name or current_user.email or current_user.user_id,
                    reason=f"Role '{current_user.role}' lacked any of required permissions: {', '.join(required_permissions)}.",
                    source="System",
                )
            except Exception:
                pass
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Insufficient permissions to access this resource.",
            )
        return current_user

    return _dependency


def require_super_admin(
    current_user: AuthenticatedUser = Depends(get_current_user),
) -> AuthenticatedUser:
    """Strictly enforce that the authenticated user is an active Super Admin with manage_permissions."""
    if (current_user.role or "").strip().lower() != "super_admin" or not current_user.has_permission("manage_permissions"):
        try:
            import audit_timeline_service

            audit_timeline_service.append_audit_log(
                action="unauthorized_access_blocked",
                category="Security",
                entity_type="endpoint",
                entity_id="role_master",
                actor_user_id=current_user.user_id,
                actor_name=current_user.full_name or current_user.email or current_user.user_id,
                reason=f"Role '{current_user.role}' attempted Super Admin Role Master action without authorization.",
                source="System",
            )
        except Exception:
            pass
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only authorized Super Admin users can manage Role Master definitions.",
        )
    return current_user
