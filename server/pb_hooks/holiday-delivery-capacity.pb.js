routerAdd('GET','/api/shop/holiday-delivery-capacity',(e)=>{
 e.response.header().set('Cache-Control','no-store');
 return e.json(200,require(`${__hooks}/lib/holiday-delivery-capacity.js`).status($app));
});