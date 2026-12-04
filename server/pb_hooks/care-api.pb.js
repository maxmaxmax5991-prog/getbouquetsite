routerAdd('GET','/api/integrations/care/reviews',(e)=>{
 const api=require(`${__hooks}/lib/care-api.js`);
 e.response.header().set('Cache-Control','no-store');
 if(!api.authorized($app,e))return e.json(401,{message:'Unauthorized'});
 return api.list($app,e);
});
routerAdd('GET','/api/integrations/care/reviews/{id}/messages',(e)=>{
 const api=require(`${__hooks}/lib/care-api.js`);
 e.response.header().set('Cache-Control','no-store');
 if(!api.authorized($app,e))return e.json(401,{message:'Unauthorized'});
 return api.messages($app,e);
});
