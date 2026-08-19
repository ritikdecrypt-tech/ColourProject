const { withDangerousMod, withGradleProperties } = require('expo/config-plugins');
const fs = require('fs');
const path = require('path');

function withGradleNetworkTimeout(config) {
  config = withDangerousMod(config, [
    'android',
    async (modConfig) => {
      const file = path.join(
        modConfig.modRequest.platformProjectRoot,
        'gradle/wrapper/gradle-wrapper.properties'
      );
      let contents = fs.readFileSync(file, 'utf8');
      if (contents.includes('networkTimeout=')) {
        contents = contents.replace(/networkTimeout=\d+/, 'networkTimeout=120000');
      } else {
        contents += '\nnetworkTimeout=120000\n';
      }
      fs.writeFileSync(file, contents);
      return modConfig;
    },
  ]);

  return withGradleProperties(config, (modConfig) => {
    const keys = new Set([
      'systemProp.java.net.useSystemProxies',
      'systemProp.http.proxyHost',
      'systemProp.https.proxyHost',
      'systemProp.socksProxyHost',
    ]);
    modConfig.modResults = modConfig.modResults.filter((item) => !keys.has(item.key));
    modConfig.modResults.push(
      { type: 'property', key: 'systemProp.java.net.useSystemProxies', value: 'false' },
      { type: 'property', key: 'systemProp.http.proxyHost', value: '' },
      { type: 'property', key: 'systemProp.https.proxyHost', value: '' },
      { type: 'property', key: 'systemProp.socksProxyHost', value: '' }
    );

    const jvmArgs = modConfig.modResults.find((item) => item.key === 'org.gradle.jvmargs');
    if (jvmArgs && !String(jvmArgs.value).includes('useSystemProxies')) {
      jvmArgs.value = `${jvmArgs.value} -Djava.net.useSystemProxies=false`;
    }
    return modConfig;
  });
}

module.exports = withGradleNetworkTimeout;
