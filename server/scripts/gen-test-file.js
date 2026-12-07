// Writes a synthetic CSV for load testing: node scripts/gen-test-file.js <rows> <out.csv>
// Every value is made up. Coordinates stay inside Singapore.
import { createWriteStream } from 'node:fs'
import { once } from 'node:events'

const rows = Number(process.argv[2] || 1_000_000)
const out = createWriteStream(process.argv[3] || 'load-test.csv')
const types = ['Engineering Topo', '3D LiDAR Interior', 'Recess Area']
const stages = ['Requested', 'Fieldwork', 'Processing', 'QC', 'Approved']
const towns = ['Ang Mo Kio', 'Bedok', 'Bishan', 'Punggol', 'Tampines', 'Woodlands', 'Yishun']
const formats = ['DWG', 'LAS', 'PDF']
let seed = 42
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648)

out.write('plan_id,survey_type,town,block,survey_date,status,surveyor,file_format,lat,lon\n')
for (let i = 0; i < rows; i++) {
  const t = i % 3
  const d = new Date(Date.UTC(2015, 0, 1) + Math.floor(rnd() * 3650) * 86400000).toISOString().slice(0, 10)
  const line = `LOAD-${String(i).padStart(7, '0')},${types[t]},${towns[i % towns.length]},Blk ${100 + (i % 880)},${d},` +
    `${stages[i % 5]},Surveyor ${i % 50},${formats[t]},${(1.25 + rnd() * 0.2).toFixed(6)},${(103.65 + rnd() * 0.4).toFixed(6)}\n`
  if (!out.write(line)) await once(out, 'drain')
}
out.end()
await once(out, 'finish')
console.log(`wrote ${rows} rows`)
