export function oplFamilyOwner(env: NodeJS.ProcessEnv = process.env): string {
  return env.OPL_FAMILY_OWNER || env.GITHUB_REPOSITORY_OWNER || 'gaofeng21cn';
}
