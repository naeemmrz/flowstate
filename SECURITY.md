# Security

FlowState runs entirely on your computer: there is no server and no account. The security questions
that matter are therefore about files and the local machine, for example:

- a file (FCS, FlowJo workspace, Gating-ML, `.flowstate` project, pasted matrix) that makes the app
  run code, read or write files it should not, or contact the network;
- an exported table, figure or report that carries something harmful to the program that opens it;
- the local bridge used by the Claude feature accepting a connection it should refuse;
- the app sending data anywhere without the user having asked for it.

## Reporting

Please report such a problem privately, not in a public issue: on the repository's **Security** tab
choose **Report a vulnerability**. Include the version, the platform and the steps or the file that
shows it. You will get an answer as soon as the report has been read; this is a research project
maintained by one person, so allow a few days.

Fixes are made on the latest release only.
