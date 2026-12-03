require('dotenv').config({ path: require('path').resolve(__dirname, '../.env') })
const { pool } = require('../db')
const { syncProjectPreCalls } = require('../utils/projectPreCalls')

async function main() {
  const res = await pool.query(
    `SELECT id, name, status FROM projects WHERE status IN ('upcoming', 'ongoing') ORDER BY created_at ASC`
  )
  let totalPreCalls = 0
  for (const row of res.rows) {
    const synced = await syncProjectPreCalls(row.id)
    totalPreCalls += synced.length
    console.log(`[backfill] ${row.name} (${row.status}) -> ${synced.length} cluster pre-call(s)`)
  }
  console.log(`[backfill] Completed: ${res.rows.length} project(s), ${totalPreCalls} cluster pre-call(s).`)
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('[backfill] Failed:', err)
    process.exit(1)
  })
