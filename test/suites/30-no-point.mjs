/* Students and classes with no waiting point, and the ground floor. */
import bcrypt from 'bcryptjs';

export default async function ({ sql, actor, ok }) {
  await sql.query(`INSERT INTO staff (username,full_name,role,password_hash) VALUES ('admin','مدير','admin',$1)`,
    [await bcrypt.hash('secret123', 10)]);
  const A = actor();
  const api = async (path, method = 'GET', body) => A(path, { method, body });
  await api('/api/staff/login','POST',{username:'admin',password:'secret123'});

  const ground=await api('/api/admin/classes','POST',{code:'Kg1-ارضي',floor:'0'});
  ok(ground.data?.floor===0,'a class on the ground floor keeps floor 0',JSON.stringify(ground.data?.floor));
  const cls=ground.data;

  const add=await api('/api/admin/students','POST',{full_name:'طالب بلا نقطة',class_id:cls.id,point_id:null});
  ok(add.status===200 && add.data.point_id===null,'add a student with «بلا نقطة»',`${add.status} ${JSON.stringify(add.data)}`);

  const placed=await api('/api/admin/students','POST',{full_name:'طالب بنقطة',class_id:cls.id,point_id:2});
  ok(placed.data?.point_id===2,'add a student with a point');

  const edit=await api(`/api/admin/students/${placed.data.id}`,'PATCH',{full_name:'اسم معدل',point_id:null});
  ok(edit.status===200 && edit.data.point_id===null && edit.data.full_name==='اسم معدل','rename and clear the point (your case)',`${edit.status} ${JSON.stringify(edit.data)}`);

  const keep=await api(`/api/admin/students/${add.data.id}`,'PATCH',{full_name:'اسم فقط'});
  ok(keep.status===200 && keep.data.point_id===null,'rename without touching the point');

  await api(`/api/admin/students/${add.data.id}`,'PATCH',{point_id:3});
  const keep2=await api(`/api/admin/students/${add.data.id}`,'PATCH',{full_name:'اسم مرة أخرى'});
  ok(keep2.data?.point_id===3,'renaming leaves an existing point in place');

  const asg=await api('/api/admin/points/assign-class','POST',{class_id:cls.id,point_id:null,only_unassigned:false});
  ok(asg.status===200,'assign a whole class to «بلا نقطة»',`${asg.status} ${JSON.stringify(asg.data)}`);

  ok((await api('/api/admin/students?class_id=&point_id=')).data?.length===2,'empty filters return everyone, not nobody');
  ok((await api('/api/admin/students','POST',{full_name:'صفر',class_id:cls.id,point_id:0})).data?.point_id===null,'point_id 0 is treated as none, not a broken reference');
}
