if(process.argv.includes('--help')){
  console.log('Creates the initial owner only when none exists. Configure APP_MODE=live, DATABASE_URL, APP_ENCRYPTION_KEY, SESSION_SECRET, INITIAL_OWNER_USERNAME, INITIAL_OWNER_PASSWORD, and INITIAL_OWNER_TOTP_SECRET first. Existing owners are never reset.');
}else{
  try{
    if(process.env.APP_MODE!=='live'||!process.env.DATABASE_URL||!process.env.INITIAL_OWNER_USERNAME||!process.env.INITIAL_OWNER_PASSWORD||!process.env.INITIAL_OWNER_TOTP_SECRET)throw new Error('OWNER_BOOTSTRAP_CONFIGURATION_REQUIRED');
    const {bootstrapOwner}=await import(new URL('../dist/server.js',import.meta.url));
    await bootstrapOwner();
    console.log('Initial owner setup completed. Existing accounts were preserved.');
  }catch{
    console.error('OWNER_BOOTSTRAP_FAILED: check the required environment values, initial database migration, and server build.');process.exitCode=1;
  }
}
