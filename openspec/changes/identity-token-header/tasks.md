## 1. Carry the user token in a header

- [ ] 1.1 #45 GET /v1/identity reads the user token from X-Identity-Token, falling back to the CF_Authorization cookie
- [ ] 1.2 #47 Verify the user token header against the deployed Access-gated Worker (depends on 1.1)
