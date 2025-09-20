/* ==============
  Attendance App JS (single-class, secure student IDs, one-time attendance)
  ============== */

const db = new Dexie("AttendanceAppDB");

// Database schema with unique constraint on (classId + studentId)
db.version(1).stores({
  classes: "++id, name",
  students: "++id, classId, studentId, name",
  attendance: "++id, classId, studentId, date, status, synced"
});

db.version(2).stores({
  classes: "++id, name",
  students: "++id, &[classId+studentId], classId, studentId, name", // unique compound index
  attendance: "++id, classId, studentId, date, status, synced"
}).upgrade(async tx => {
  const all = await tx.table('students').toArray();
  const seen = new Set();
  for (const s of all) {
    const key = `${s.classId}||${s.studentId}`;
    if (seen.has(key)) {
      await tx.table('students').delete(s.id);
    } else {
      seen.add(key);
    }
  }
});

const el = id => document.getElementById(id);
const elements = {
  classesList: el('classesList'), classSelect: el('classSelect'),
  selectedClassName: el('selectedClassName'), studentList: el('studentList'),
  preview: el('preview'), scannerToggle: el('scannerToggle'),
  syncBtn: el('syncBtn'), genAllQR: el('genAllQR'), csvImport: el('csvImport'),
  statusChip: el('statusChip'), presentCount: el('presentCount'),
  absentCount: el('absentCount'), exportBtn: el('exportBtn'),
  downloadReport: el('downloadReport'), manualBtn: el('manualBtn'),
  clearBtn: el('clearBtn'), currentDate: el('currentDate'),
  viewSubtitle: el('viewSubtitle'), langSelect: el('langSelect'),
  newClassBtn: el('newClassBtn'),
};

let selectedClassId = null, codeReader = null, scanning = false;

function formatDate(d=new Date()){
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
}
elements.currentDate.innerText = formatDate();

/* ----- Localization ----- */
const i18n = {
  en:{'Teacher View':'Teacher View','Select a class and start scanning':'Select a class and start scanning'},
  hi:{'Teacher View':'शिक्षक दृश्य','Select a class and start scanning':'कृपया कक्षा चुनें और स्कैनिंग शुरू करें'},
  mr:{'Teacher View':'शिक्षक दृष्य','Select a class and start scanning':'कृपया वर्ग निवडा आणि स्कॅन सुरू करा'}
};
elements.langSelect.addEventListener('change', e=>{
  const lang = e.target.value;
  el('viewTitle').innerText = i18n[lang]['Teacher View'];
  el('viewSubtitle').innerText = i18n[lang]['Select a class and start scanning'];
});

/* ----- Status chip ----- */
function flashStatus(msg,ms=1800){
  elements.statusChip.innerText = msg;
  gsap.fromTo(elements.statusChip,{scale:0.9},{scale:1,duration:0.4,ease:"back.out(1.4)"});
  setTimeout(updateOnlineStatus, ms);
}
function updateOnlineStatus(){
  const online = navigator.onLine;
  elements.statusChip.innerText = online?'Online':'Offline';
}
window.addEventListener('online', updateOnlineStatus);
window.addEventListener('offline', updateOnlineStatus);
updateOnlineStatus();

/* ----- Single-class mode ----- */
async function ensureSingleClass(){
  const count = await db.classes.count();
  if(count === 0){
    await db.classes.add({name:'Class'});
  } else if(count > 1){
    const classes = await db.classes.toArray();
    const keep = classes[0];
    for(let i=1;i<classes.length;i++){
      await db.classes.delete(classes[i].id);
    }
  }
  const cls = await db.classes.toCollection().first();
  if(cls){
    selectedClassId = cls.id;
    elements.selectedClassName.innerText = cls.name;
  }
  if(elements.newClassBtn) elements.newClassBtn.style.display = 'none';
  if(elements.classesList) elements.classesList.style.display = 'none';
  if(elements.classSelect) elements.classSelect.style.display = 'none';
}

/* ----- Class logic (still exists internally) ----- */
async function refreshClasses(){
  const classes = await db.classes.toArray();
  elements.classesList.innerHTML = '';
  elements.classSelect.innerHTML = '<option value="">Select Class</option>';
  classes.forEach(c=>{
    const opt=document.createElement('option'); opt.value=c.id; opt.innerText=c.name;
    elements.classSelect.appendChild(opt);
  });
}
window.selectClass = async function(id){
  selectedClassId=id;
  const cls=await db.classes.get(id);
  elements.selectedClassName.innerText=cls.name;
  loadStudents(id);
};

/* ----- Add student (manual) ----- */
el('manualBtn').addEventListener('click', async()=>{
  if(!selectedClassId){ alert('No active class available'); return; }
  const sid = prompt('Student ID:'); if(!sid) return;
  const name = prompt('Student Name:'); if(!name) return;

  const exists = await db.students.where({classId:selectedClassId, studentId:sid}).first();
  if(exists){
    alert('Error: Student ID already exists in this class.');
    return;
  }

  try{
    await db.students.add({classId:selectedClassId, studentId:sid, name});
    await loadStudents(selectedClassId);
    flashStatus('Student added');
  }catch(err){
    alert('Could not add student (duplicate or DB error).');
  }
});

/* ----- CSV import ----- */
elements.csvImport.addEventListener('change', async (ev) => {
  const f = ev.target.files[0];
  if(!f){ return; }
  if(!selectedClassId){ alert('No active class'); return; }

  const text = await f.text();
  const lines = text.split(/\r?\n/).map(l=>l.trim()).filter(l=>l.length>0);
  let added = 0, skipped = 0, malformed = 0;
  for(const line of lines){
    const parts = line.split(',');
    if(parts.length < 2){ malformed++; continue; }
    const sid = parts[0].trim(), name = parts.slice(1).join(',').trim();
    if(!sid || !name){ malformed++; continue; }
    const exists = await db.students.where({classId:selectedClassId, studentId:sid}).first();
    if(exists){ skipped++; continue; }
    try{
      await db.students.add({classId:selectedClassId, studentId:sid, name});
      added++;
    }catch(e){
      skipped++;
    }
  }
  flashStatus(`Imported: ${added}, Skipped: ${skipped}, Bad: ${malformed}`,3000);
  ev.target.value = '';
  loadStudents(selectedClassId);
});

/* ----- Load students ----- */
async function loadStudents(cid){
  const students=await db.students.where({classId:cid}).toArray();
  elements.studentList.innerHTML='';
  for(let s of students){
    const r=document.createElement('div');
    r.className='student-row'; r.id=`student-${s.id}`;
    r.innerHTML=`<div>${s.name} (${s.studentId})</div>
      <div><button class="btn ghost" onclick="markAttendance(${s.id})">Mark</button>
      <div class="chip" id="status-${s.id}">-</div></div>`;
    elements.studentList.appendChild(r);
  }
}

/* ----- Attendance ----- */
async function markAttendance(sid,status='present',date=formatDate()){
  const s=await db.students.get(sid); if(!s) return;
  const existing=await db.attendance.where({classId:s.classId,studentId:s.studentId,date}).first();
  if(existing){
    alert('Attendance already recorded today.');
    return;
  }
  await db.attendance.add({classId:s.classId,studentId:s.studentId,date,status,synced:false});
  el('status-'+sid).innerText=status.toUpperCase();
  flashStatus('Marked');
}

/* ----- Scanner ----- */
async function startScanner(){
  if(!selectedClassId){alert('No active class');return;}
  if(scanning) return;
  codeReader=new ZXing.BrowserMultiFormatReader();
  const devices=await ZXing.BrowserCodeReader.listVideoInputDevices();
  const cam=devices[0];
  await codeReader.decodeFromVideoDevice(cam.deviceId,'preview',(result,err)=>{
    if(result) handleQR(result.getText());
  });
  scanning=true; elements.scannerToggle.innerText='Stop Scanner';
}
async function stopScanner(){
  if(codeReader) codeReader.reset();
  scanning=false; elements.scannerToggle.innerText='Start Scanner';
}
elements.scannerToggle.addEventListener('click',()=>{scanning?stopScanner():startScanner();});

async function handleQR(text){
  let p;
  try{ p = JSON.parse(text); }catch{ p = {studentId:text}; }
  const stu = await db.students.where({classId:selectedClassId, studentId:p.studentId}).first();
  if(stu){
    await markAttendance(stu.id);
  } else {
    alert('Student not found');
  }
}

/* ----- Export CSV ----- */
el('exportBtn').addEventListener('click',async()=>{
  const date=formatDate();
  if(!selectedClassId){ alert('No active class'); return;}
  const students=await db.students.where({classId:selectedClassId}).toArray();
  const rows=[['ID','Name','Date','Status']];
  for(let s of students){
    const rec=await db.attendance.where({classId:selectedClassId,studentId:s.studentId,date}).first();
    rows.push([s.studentId, `"${s.name.replace(/"/g,'""')}"`, date, rec?rec.status:'absent']);
  }
  const csv=rows.map(r=>r.join(',')).join('\n');
  const blob=new Blob([csv],{type:'text/csv'}); saveAs(blob,'attendance.csv');
});

/* ----- Clear Today's Attendance ----- */
el('clearBtn').addEventListener('click', async ()=>{
  if(!selectedClassId){ alert('No active class'); return; }
  if(!confirm('Clear all attendance records for today?')) return;
  const date = formatDate();
  const toClear = await db.attendance.where({classId:selectedClassId, date}).toArray();
  for(const rec of toClear) await db.attendance.delete(rec.id);
  await loadStudents(selectedClassId);
  flashStatus('Today\'s attendance cleared');
});

/* ----- Init ----- */
(async()=>{
  await ensureSingleClass();
  await refreshClasses();
  const cls = await db.classes.toCollection().first();
  if(cls){
    selectedClassId = cls.id;
    elements.selectedClassName.innerText = cls.name;
    await loadStudents(selectedClassId);
  }
})();