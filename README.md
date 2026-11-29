# 이터널 리턴 랭크 방송 오버레이

방송 화면에 티어·점수·최근 순위를 띄우는 오버레이예요.

**https://er-overlay.sagomchk.kr/** 에서 닉네임을 조회하고 표시할 정보를 고른 뒤, **오버레이 링크 만들기**로 만든 링크를 방송 프로그램(OBS, PRISM 등)의 브라우저 소스에 넣으면 돼요. 오버레이는 3분마다 갱신돼요.

## 구조

```
방송 프로그램 ──▶ GitHub Pages (docs/) ──▶ Cloudflare Worker (worker/) ──▶ ER Open API
                  화면, API 키 없음        API 키 보관·조회·계산
```

| 경로 | 내용 |
|---|---|
| `docs/index.html` | 화면 구조 (주소 뒤에 `?nick=`이 있으면 오버레이, 없으면 설정 화면) |
| `docs/style.css` | 모양 |
| `docs/app.js` | 동작 (티어 계산, 오버레이 그리기, 조회, 설정 화면) |
| `docs/img/` | 티어 아이콘 |
| `worker/src/index.js` | `GET /overlay?nick=&count=` 하나로 필요한 ER API를 모두 불러 결과만 돌려줘요 |
| `worker/wrangler.toml` | 허용 사이트(`ALLOWED_ORIGINS`), 허용 닉네임(`ALLOWED_NICKS`, 비우면 전체) |

## 배포

- **페이지:** `main` 브랜치에 push하면 GitHub Pages가 `docs/`를 배포해요. 도메인은 `docs/CNAME`.
- **Worker:**
  ```powershell
  cd worker
  npx wrangler deploy
  ```
  API 키는 `npx wrangler secret put ER_API_KEY`로 한 번만 등록해요. 코드에는 넣지 않아요.
- **상태 확인:** https://er-overlay-proxy.sagomchk.workers.dev/health → `{"ok":true,"keySet":true}`

## 코드 형태

`npx prettier --write docs worker/src`로 정리해요 (`.prettierrc`, `.editorconfig`). 기능별로 묶고, 다른 기능으로 넘어갈 때 한 줄 띄워요.

## 로컬 테스트

```powershell
python -m http.server 8080 --directory docs
```

`http://localhost:8080`에서 열어요. Worker 코드를 고쳤을 때는 `worker/.dev.vars`에 `ER_API_KEY=키`를 적고 `npx wrangler dev --port 8787`로 띄운 뒤, 주소 뒤에 `?api=http://localhost:8787`을 붙여요.
