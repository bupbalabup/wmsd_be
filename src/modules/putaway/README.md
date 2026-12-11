# putaway

Purchase put-away (cất hàng): opens the internal requirement and PUTAWAY transfer order of a posted purchase receipt, suggests and reserves destination bins, and confirms placement. Mounted at `/api/putaway`; contract in [git_doc/docs/08_api/putaway/PUTAWAY_API.md](../../../git_doc/docs/08_api/putaway/PUTAWAY_API.md).

Split out of the removed `transfers` module on 12/12/2026 so it can be reused. `destination-capacity.js` and `bin-candidates.js` are also used by location-movements and customer returns. The inter-warehouse transfer code is on branch `backup/warehouse-transfer-bf04`.
