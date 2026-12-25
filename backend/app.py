import os
import logging
from contextlib import asynccontextmanager
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, JSONResponse
from backend.db import init_db, _get_pool
from backend.routes.auth_routes import router as auth_router
from backend.routes.events_routes import router as events_router
from backend.routes.upload_routes import router as upload_router
from backend.routes.search_routes import router as search_router
from backend.routes.share_routes import router as share_router

logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(application):
    init_db()
    yield


app = FastAPI(title='GrabPic API', lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "https://grabpic-mu.vercel.app",
    ],
    allow_credentials=True,
    allow_methods=['*'],
    allow_headers=['*'],
)

app.include_router(auth_router)
app.include_router(events_router)
app.include_router(upload_router)
app.include_router(search_router)
app.include_router(share_router)


@app.exception_handler(Exception)
async def global_exception_handler(request: Request, exc: Exception):
    """Catch-all for any unhandled exception.

    Logs the full traceback server-side and returns a safe,
    generic message to the client so internal details are never exposed.
    """
    logger.exception('Unhandled error on %s %s', request.method, request.url.path)
    return JSONResponse(
        status_code=500,
        content={'detail': 'An unexpected error occurred. Please try again later.'},
    )


@app.get('/health')
def health():
    """Keep-alive endpoint for uptime monitoring.

    Runs a trivial query so each check also counts as database activity
    (keeps the Aiven service from idling). Returns 503 if the DB is unreachable
    so the uptime monitor alerts you.
    """
    pool = None
    conn = None
    try:
        pool = _get_pool()
        conn = pool.getconn()
        with conn.cursor() as cur:
            cur.execute('SELECT 1')
            cur.fetchone()
        conn.rollback()
        pool.putconn(conn)
        return {'status': 'ok', 'db': 'ok'}
    except Exception:
        logger.exception('Health check: database unreachable')
        if pool is not None and conn is not None:
            # Drop the broken connection instead of returning it to the pool
            pool.putconn(conn, close=True)
        return JSONResponse(status_code=503, content={'status': 'degraded', 'db': 'unreachable'})

# ---------- Serve built frontend in production (Docker) ----------
STATIC_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'static')

if os.path.isdir(STATIC_DIR):
    # Serve JS/CSS/assets at /assets/...
    app.mount('/assets', StaticFiles(directory=os.path.join(STATIC_DIR, 'assets')), name='assets')

    # SPA catch-all: any non-API route returns index.html
    @app.get('/{full_path:path}')
    async def spa_fallback(full_path: str):
        file_path = os.path.join(STATIC_DIR, full_path)
        if full_path and os.path.isfile(file_path):
            return FileResponse(file_path)
        return FileResponse(os.path.join(STATIC_DIR, 'index.html'))
